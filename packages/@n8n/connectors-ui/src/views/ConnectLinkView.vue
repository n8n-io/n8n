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
	N8nLoading,
	N8nSelect2,
	N8nTabs,
	N8nText,
} from '@n8n/design-system';
import { computed, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';

import { ApiError, connectLinksApi, connectionsApi, instancesApi, upstreamOAuthApi } from '@/api';
import AuthFieldsForm from '@/components/AuthFieldsForm.vue';
import FocusedPage from '@/components/FocusedPage.vue';
import FormField from '@/components/FormField.vue';
import IntegrationIcon from '@/components/IntegrationIcon.vue';
import N8nInstanceConnectForm from '@/components/N8nInstanceConnectForm.vue';
import { useCatalog } from '@/composables/useCatalog';
import { t } from '@/i18n';
import { isApiKeyMethod } from '@/utils/auth';
import { formatDateTime } from '@/utils/format';
import { needsReconnect, reconnectInstance } from '@/utils/n8nInstances';
import { asString } from '@/utils/select';

const props = defineProps<{ code: string }>();

type Mode = 'manual' | 'n8n';

const { getIntegration } = useCatalog();
const route = useRoute();
const router = useRouter();

/** The select item that shows the form to connect another n8n instance. */
const NEW_INSTANCE = '__new__';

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
/** Shows the form to connect an n8n instance instead of the instance select. */
const connectingInstance = ref(false);
/** The instance that the user just connected, from the return URL. */
const returnedInstance = ref<string | undefined>();
const reconnectNeeded = ref(false);
const reconnecting = ref(false);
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
// n8n has credentials only for API key methods, so OAuth-only services cannot be imported.
const canImport = computed(() => (detail.value?.auth ?? []).some(isApiKeyMethod));
const method = computed<AuthMethod | undefined>(() =>
	detail.value?.auth.find((item) => item.id === methodId.value),
);
const apiKeyMethod = computed(() =>
	method.value && isApiKeyMethod(method.value) ? method.value : undefined,
);
const isOAuth = computed(() => method.value?.type === 'mcpOAuth');
const methodItems = computed(() =>
	(detail.value?.auth ?? []).map((item) => ({ value: item.id, label: item.title })),
);
const instanceItems = computed(() => [
	...(instances.value ?? []).map((item) => ({ value: item.id, label: item.name })),
	{ value: NEW_INSTANCE, label: t('import.connectAnother') },
]);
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
		(apiKeyMethod.value?.fields ?? []).map((field) => [field.name, field.default ?? '']),
	);
	if (authMethod && detail.value) {
		name.value =
			authMethod.type === 'mcpOAuth'
				? detail.value.title
				: t('connections.form.defaultName', {
						integration: detail.value.title,
						method: authMethod.title,
					});
	}
}

/** After an OAuth sign-in, the server sends the browser back here with the result in the query. */
async function readOAuthResult() {
	const { oauth, oauthError, connection: connectionId, instance, mode: queryMode } = route.query;
	if (queryMode === 'n8n') {
		// Back from n8n: open the import tab with the instance the user just connected.
		returnedInstance.value = typeof instance === 'string' ? instance : undefined;
		mode.value = 'n8n';
	}
	if (oauth !== undefined || oauthError !== undefined || queryMode !== undefined) {
		await router.replace({ query: {} });
	}
	if (typeof oauthError === 'string') submitError.value = oauthError;
	if (oauth !== 'connected' || typeof connectionId !== 'string') return;
	const connection = (await connectionsApi.list()).find((item) => item.id === connectionId);
	if (!connection) return;
	result.value = {
		connection,
		test: { ok: connection.lastTestStatus !== 'error', message: connection.lastTestError },
	};
}

async function load() {
	loading.value = true;
	loadError.value = null;
	notFound.value = false;
	try {
		link.value = await connectLinksApi.get(props.code);
		await readOAuthResult();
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
		const returned = instances.value.find((item) => item.id === returnedInstance.value);
		if (returned) await selectInstance(returned.id);
		else if (instances.value.length === 1) await selectInstance(instances.value[0].id);
		else if (instances.value.length === 0) connectingInstance.value = true;
	} catch (e) {
		submitError.value = toMessage(e);
	} finally {
		importLoading.value = false;
	}
}

watch(mode, async (value) => {
	// Keep an error from n8n's sign-in, which arrives together with the mode.
	if (!returnedInstance.value) submitError.value = null;
	if (value === 'n8n') await loadInstances();
});

async function selectInstance(value: string | undefined) {
	if (value === NEW_INSTANCE) {
		connectingInstance.value = true;
		return;
	}
	connectingInstance.value = false;
	reconnectNeeded.value = false;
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
		const selected = instances.value?.find((item) => item.id === value);
		reconnectNeeded.value = needsReconnect(e) && selected?.authType === 'oauth';
	} finally {
		importLoading.value = false;
	}
}

/** An instance added with an API key. A sign-in comes back through the return path instead. */
async function onInstanceCreated(created: N8nInstanceDto) {
	instances.value = [...(instances.value ?? []), created];
	await selectInstance(created.id);
}

async function reconnect() {
	const selected = instances.value?.find((item) => item.id === instanceId.value);
	if (!selected) return;
	reconnecting.value = true;
	try {
		await reconnectInstance(selected, n8nReturnPath.value);
	} catch (e) {
		submitError.value = toMessage(e);
		reconnecting.value = false;
	}
}

const n8nReturnPath = computed(() => `/connect/${props.code}?mode=n8n`);

function missingFields(): string[] {
	return (apiKeyMethod.value?.fields ?? [])
		.filter((field) => field.required && !values.value[field.name]?.trim())
		.map((field) => field.title);
}

/** Sends the browser to the service's sign-in page. The server finishes the connection. */
async function signIn() {
	if (!method.value || !link.value) return;
	submitting.value = true;
	try {
		const { authorizationUrl } = await upstreamOAuthApi.start({
			integrationSlug: link.value.integrationSlug,
			authMethodId: method.value.id,
			name: name.value.trim() || undefined,
			connectLinkCode: props.code,
			returnPath: `/connect/${props.code}`,
		});
		window.location.assign(authorizationUrl);
	} catch (e) {
		if (e instanceof ApiError && (e.status === 404 || e.status === 410)) await load();
		submitError.value = toMessage(e);
		submitting.value = false;
	}
}

async function submit() {
	submitError.value = null;
	if (mode.value === 'manual' && isOAuth.value) {
		await signIn();
		return;
	}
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
			mode.value === 'manual' && apiKeyMethod.value
				? await connectLinksApi.complete(props.code, {
						mode: 'manual',
						name: name.value.trim() || undefined,
						authMethodId: apiKeyMethod.value.id,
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

				<N8nTabs
					v-if="canImport"
					v-model="mode"
					:options="modeTabs"
					show-border
					data-test-id="connect-link-mode"
				/>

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
						<AuthFieldsForm v-if="apiKeyMethod" v-model="values" :method="apiKeyMethod" />
						<N8nText v-else size="small" color="text-light" data-test-id="connect-link-oauth-hint">
							{{ t('connectLink.oauth.hint', { integration: link.integrationTitle }) }}
						</N8nText>
					</template>
				</template>

				<template v-else-if="mode === 'n8n'">
					<N8nLoading v-if="importLoading && !instances" :rows="2" />
					<template v-else-if="instances && connectingInstance">
						<N8nText bold>{{ t('import.connectTitle') }}</N8nText>
						<N8nInstanceConnectForm
							:return-path="n8nReturnPath"
							:cancelable="instances.length > 0"
							@created="onInstanceCreated"
							@cancel="connectingInstance = false"
						/>
					</template>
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
					<template v-if="reconnectNeeded" #actions>
						<N8nButton
							size="small"
							:loading="reconnecting"
							data-test-id="connect-link-reconnect"
							@click="reconnect"
						>
							{{ t('instances.reconnect') }}
						</N8nButton>
					</template>
				</N8nCallout>

				<div :class="$style.footer">
					<N8nText size="small" color="text-light">
						{{ t('connectLink.expires', { time: formatDateTime(link.expiresAt) }) }}
					</N8nText>
					<N8nButton
						v-if="!(mode === 'n8n' && connectingInstance)"
						type="submit"
						size="large"
						:loading="submitting"
						:disabled="!canSubmit"
						data-test-id="connect-link-submit"
					>
						{{
							mode === 'manual' && isOAuth
								? t('connectLink.oauth.submit', { integration: link.integrationTitle })
								: t('connectLink.submit')
						}}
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
