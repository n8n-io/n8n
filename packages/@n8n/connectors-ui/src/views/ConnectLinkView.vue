<script setup lang="ts">
import type {
	AuthMethod,
	CompleteConnectLinkResultDto,
	ConnectLinkDto,
	IntegrationDetailDto,
	N8nCredentialDto,
	N8nInstanceDto,
} from '@n8n/connectors-manifest';
import {
	N8nButton,
	N8nCallout,
	N8nHeading,
	N8nInput,
	N8nLink,
	N8nLoading,
	N8nSelect2,
	N8nTabs,
	N8nText,
} from '@n8n/design-system';
import { computed, ref, watch } from 'vue';

import { ApiError, connectLinksApi, instancesApi } from '@/api';
import AuthFieldsForm from '@/components/AuthFieldsForm.vue';
import FocusedPage from '@/components/FocusedPage.vue';
import FormField from '@/components/FormField.vue';
import IntegrationIcon from '@/components/IntegrationIcon.vue';
import { useCatalog } from '@/composables/useCatalog';
import { t } from '@/i18n';
import { formatDateTime } from '@/utils/format';
import { asString } from '@/utils/select';

const props = defineProps<{ code: string }>();

type Mode = 'manual' | 'n8n';

const { getIntegration } = useCatalog();

const link = ref<ConnectLinkDto | null>(null);
const detail = ref<IntegrationDetailDto | null>(null);
const loading = ref(true);
const loadError = ref<string | null>(null);
const notFound = ref(false);

const mode = ref<Mode>('manual');
const methodId = ref<string | undefined>();
const name = ref('');
const values = ref<Record<string, string>>({});

const instances = ref<N8nInstanceDto[] | null>(null);
const instanceId = ref<string | undefined>();
const credentials = ref<N8nCredentialDto[] | null>(null);
const credentialId = ref<string | undefined>();
const importLoading = ref(false);

const submitting = ref(false);
const submitError = ref<string | null>(null);
const result = ref<CompleteConnectLinkResultDto | null>(null);

const modeTabs = computed(() => [
	{ value: 'manual' as const, label: t('connectLink.mode.manual') },
	{ value: 'n8n' as const, label: t('connectLink.mode.n8n') },
]);
const method = computed<AuthMethod | undefined>(() =>
	detail.value?.auth.find((item) => item.id === methodId.value),
);
const methodItems = computed(() =>
	(detail.value?.auth ?? []).map((item) => ({ value: item.id, label: item.title })),
);
const instanceItems = computed(() =>
	(instances.value ?? []).map((item) => ({ value: item.id, label: item.name })),
);
const credentialItems = computed(() =>
	(credentials.value ?? []).map((item) => ({
		value: item.id,
		label: item.importedConnectionId
			? t('connectLink.n8n.alreadyImported', { name: item.name })
			: item.name,
	})),
);
const canSubmit = computed(() =>
	mode.value === 'manual' ? !!method.value : !!instanceId.value && !!credentialId.value,
);

function toMessage(e: unknown) {
	return e instanceof Error ? e.message : String(e);
}

function selectMethod(value: string | undefined) {
	methodId.value = value;
	const authMethod = method.value;
	values.value = Object.fromEntries(
		(authMethod?.fields ?? []).map((field) => [field.name, field.default ?? '']),
	);
	if (authMethod && detail.value) {
		name.value = t('connections.form.defaultName', {
			integration: detail.value.title,
			method: authMethod.title,
		});
	}
}

async function load() {
	loading.value = true;
	loadError.value = null;
	notFound.value = false;
	try {
		link.value = await connectLinksApi.get(props.code);
		if (link.value.status === 'pending') {
			detail.value = await getIntegration(link.value.integrationSlug);
			if (detail.value.auth.length > 0) selectMethod(detail.value.auth[0].id);
		}
	} catch (e) {
		if (e instanceof ApiError && e.status === 404) notFound.value = true;
		else loadError.value = toMessage(e);
	} finally {
		loading.value = false;
	}
}

watch(() => props.code, load, { immediate: true });

async function loadInstances() {
	if (instances.value) return;
	importLoading.value = true;
	submitError.value = null;
	try {
		instances.value = await instancesApi.list();
		if (instances.value.length === 1) await selectInstance(instances.value[0].id);
	} catch (e) {
		submitError.value = toMessage(e);
	} finally {
		importLoading.value = false;
	}
}

watch(mode, async (value) => {
	submitError.value = null;
	if (value === 'n8n') await loadInstances();
});

async function selectInstance(value: string | undefined) {
	instanceId.value = value;
	credentialId.value = undefined;
	credentials.value = null;
	if (!value || !link.value) return;
	const slug = link.value.integrationSlug;
	importLoading.value = true;
	submitError.value = null;
	try {
		const all = await instancesApi.credentials(value);
		credentials.value = all.filter((item) => item.integrationSlug === slug);
		if (credentials.value.length === 1) credentialId.value = credentials.value[0].id;
	} catch (e) {
		submitError.value = toMessage(e);
	} finally {
		importLoading.value = false;
	}
}

function missingFields(): string[] {
	return (method.value?.fields ?? [])
		.filter((field) => field.required && !values.value[field.name]?.trim())
		.map((field) => field.title);
}

async function submit() {
	submitError.value = null;
	if (mode.value === 'manual') {
		if (!method.value) return;
		const missing = missingFields();
		if (missing.length) {
			submitError.value = t('connections.form.missing', { fields: missing.join(', ') });
			return;
		}
	}
	submitting.value = true;
	try {
		result.value =
			mode.value === 'manual' && method.value
				? await connectLinksApi.complete(props.code, {
						mode: 'manual',
						name: name.value.trim() || undefined,
						authMethodId: method.value.id,
						data: Object.fromEntries(
							Object.entries(values.value).filter(([, value]) => value !== ''),
						),
					})
				: await connectLinksApi.complete(props.code, {
						mode: 'n8n',
						instanceId: instanceId.value ?? '',
						credentialId: credentialId.value ?? '',
					});
	} catch (e) {
		// The link may have expired or been used while the page was open.
		if (e instanceof ApiError && (e.status === 404 || e.status === 409 || e.status === 410)) {
			await load();
		}
		submitError.value = toMessage(e);
	} finally {
		submitting.value = false;
	}
}
</script>

<template>
	<FocusedPage>
		<N8nLoading v-if="loading" :rows="4" />

		<template v-else-if="notFound">
			<N8nHeading tag="h1" size="xlarge">{{ t('connectLink.invalid.title') }}</N8nHeading>
			<N8nCallout theme="warning" data-test-id="connect-link-invalid">
				{{ t('connectLink.invalid.message') }}
			</N8nCallout>
		</template>

		<N8nCallout v-else-if="loadError" theme="danger">{{ loadError }}</N8nCallout>

		<template v-else-if="link">
			<div :class="$style.header">
				<IntegrationIcon :icon-url="link.iconUrl" :title="link.integrationTitle" size="large" />
				<N8nHeading tag="h1" size="xlarge" data-test-id="connect-link-title">
					{{ t('connectLink.title', { integration: link.integrationTitle }) }}
				</N8nHeading>
			</div>

			<div v-if="result" :class="$style.stack" data-test-id="connect-link-success">
				<N8nCallout :theme="result.test.ok ? 'success' : 'warning'">
					<div :class="$style.stack">
						<N8nText bold>
							{{ t('connectLink.success.title', { name: result.connection.name }) }}
						</N8nText>
						<N8nText size="small">
							{{
								result.test.ok
									? t('connectLink.success.testOk')
									: t('connectLink.success.testFailed')
							}}
						</N8nText>
						<N8nText v-if="result.test.message" size="small" color="text-light">
							{{ result.test.message }}
						</N8nText>
					</div>
				</N8nCallout>
				<N8nText bold data-test-id="connect-link-back">{{ t('connectLink.success.back') }}</N8nText>
			</div>

			<N8nCallout
				v-else-if="link.status !== 'pending'"
				theme="warning"
				data-test-id="connect-link-closed"
			>
				<div :class="$style.stack">
					<N8nText bold>
						{{ link.status === 'used' ? t('connectLink.used') : t('connectLink.expired') }}
					</N8nText>
					<N8nText size="small">{{ t('connectLink.askAgain') }}</N8nText>
				</div>
			</N8nCallout>

			<form v-else :class="$style.stack" data-test-id="connect-link-form" @submit.prevent="submit">
				<N8nText color="text-light">
					{{ t('connectLink.description', { integration: link.integrationTitle }) }}
				</N8nText>
				<N8nText size="small" color="text-light">{{ t('connectLink.secretsHint') }}</N8nText>
				<N8nCallout
					v-if="link.activeConnectionName"
					theme="info"
					data-test-id="connect-link-replaces"
				>
					{{
						t('connectLink.replaces', {
							name: link.activeConnectionName,
							integration: link.integrationTitle,
						})
					}}
				</N8nCallout>

				<N8nTabs v-model="mode" :options="modeTabs" show-border data-test-id="connect-link-mode" />

				<template v-if="mode === 'manual' && detail">
					<FormField
						v-if="detail.auth.length > 1"
						:label="t('connections.form.method')"
						input-name="connect-link-method"
						required
					>
						<N8nSelect2
							id="connect-link-method"
							:model-value="methodId"
							:items="methodItems"
							:placeholder="t('connections.form.methodPlaceholder')"
							size="medium"
							data-test-id="connect-link-method"
							@update:model-value="selectMethod(asString($event))"
						/>
					</FormField>
					<template v-if="method">
						<N8nText v-if="method.description" size="small" color="text-light">
							{{ method.description }}
						</N8nText>
						<FormField :label="t('connections.form.name')" input-name="connect-link-name">
							<N8nInput id="connect-link-name" v-model="name" data-test-id="connect-link-name" />
						</FormField>
						<AuthFieldsForm v-model="values" :method="method" />
					</template>
				</template>

				<template v-else-if="mode === 'n8n'">
					<N8nLoading v-if="importLoading && !instances" :rows="2" />
					<N8nCallout
						v-else-if="instances && instances.length === 0"
						theme="info"
						data-test-id="connect-link-no-instances"
					>
						{{ t('connectLink.n8n.noInstances') }}
						<template #actions>
							<N8nLink to="/n8n-instances" size="small" new-window>
								{{ t('import.addInstance') }}
							</N8nLink>
						</template>
					</N8nCallout>
					<template v-else-if="instances">
						<FormField :label="t('import.instance')" input-name="connect-link-instance" required>
							<N8nSelect2
								id="connect-link-instance"
								:model-value="instanceId"
								:items="instanceItems"
								:placeholder="t('import.instancePlaceholder')"
								size="medium"
								data-test-id="connect-link-instance"
								@update:model-value="selectInstance(asString($event))"
							/>
						</FormField>
						<N8nLoading v-if="importLoading" :rows="1" />
						<N8nCallout v-else-if="credentials && credentials.length === 0" theme="info">
							{{ t('connectLink.n8n.noCredentials', { integration: link.integrationTitle }) }}
						</N8nCallout>
						<FormField
							v-else-if="credentials"
							:label="t('connectLink.n8n.credential')"
							input-name="connect-link-credential"
							required
						>
							<N8nSelect2
								id="connect-link-credential"
								:model-value="credentialId"
								:items="credentialItems"
								:placeholder="t('connectLink.n8n.credentialPlaceholder')"
								size="medium"
								data-test-id="connect-link-credential"
								@update:model-value="credentialId = asString($event)"
							/>
						</FormField>
					</template>
				</template>

				<N8nCallout v-if="submitError" theme="danger" data-test-id="connect-link-error">
					{{ submitError }}
				</N8nCallout>

				<div :class="$style.footer">
					<N8nText size="small" color="text-light">
						{{ t('connectLink.expires', { time: formatDateTime(link.expiresAt) }) }}
					</N8nText>
					<N8nButton
						type="submit"
						size="large"
						:loading="submitting"
						:disabled="!canSubmit"
						data-test-id="connect-link-submit"
					>
						{{ t('connectLink.submit') }}
					</N8nButton>
				</div>
			</form>
		</template>
	</FocusedPage>
</template>

<style module>
.header {
	display: flex;
	align-items: center;
	gap: var(--spacing--sm);
}

.stack {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--sm);
}

.footer {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: var(--spacing--sm);
}
</style>
