<script lang="ts" setup>
import { computed, onMounted, ref, useTemplateRef } from 'vue';
import { useRouter } from 'vue-router';
import { useI18n } from '@n8n/i18n';
import { ResponseError } from '@n8n/rest-api-client';
import { useRBACStore } from '@n8n/stores/rbac.store';
import { useRootStore } from '@n8n/stores/useRootStore';
import { useToast } from '@n8n/composables/useToast';
import {
	N8nAlertDialog,
	N8nBadge,
	N8nButton,
	N8nCallout,
	N8nHeading,
	N8nIcon,
	N8nLink,
	N8nLoading2,
	N8nPreviewBadge,
	N8nSettingsLayout,
	N8nSettingsPageHeader,
	N8nSettingsSaveBar,
	N8nText,
} from '@n8n/design-system';
import { N8nDataTableServer } from '@n8n/design-system/legacy';
import type { TableHeader } from '@n8n/design-system/legacy';

import { useDocumentTitle } from '@/app/composables/useDocumentTitle';
import { VIEWS } from '@/app/constants';

import OidcSettingsForm from '@/features/settings/sso/components/OidcSettingsForm.vue';
import SamlSettingsForm from '@/features/settings/sso/components/SamlSettingsForm.vue';
import { useSSOStore } from '@/features/settings/sso/sso.store';

import TrustedSourceDiscoveryDialog from './TrustedSourceDiscoveryDialog.vue';
import TrustedSourceForm from './TrustedSourceForm.vue';
import TrustedSourceStatus from './TrustedSourceStatus.vue';
import { useTrustedSourcesStore } from './trusted-sources.store';
import type { TrustedSource } from './trusted-sources.types';
import {
	TRUSTED_SOURCE_SURFACES,
	holdsSsoLogin,
	isClientMissing,
	isConfigEditable,
	isEditable,
	toConfigPayload,
	toDraft,
	type TrustedSourceDraft,
} from './trusted-sources.utils';

const props = defineProps<{ id: string }>();

const i18n = useI18n();
const router = useRouter();
const documentTitle = useDocumentTitle();
const store = useTrustedSourcesStore();
const rootStore = useRootStore();
const rbacStore = useRBACStore();
const { showError, showMessage } = useToast();

const source = ref<TrustedSource | null>(null);
const isLoading = ref(true);
const notFound = ref(false);

const canOpenSsoSettings = computed(() => rbacStore.hasScope('saml:manage'));
const canUpdate = computed(
	() => !!source.value && isEditable(source.value) && rbacStore.hasScope('trustedSource:update'),
);
const canDelete = computed(
	() => !!source.value && isEditable(source.value) && rbacStore.hasScope('trustedSource:delete'),
);

const draft = ref<TrustedSourceDraft | null>(null);
const isEditing = computed(() => draft.value !== null);

const ssoStore = useSSOStore();
const oidcFormRef = useTemplateRef<InstanceType<typeof OidcSettingsForm>>('oidcForm');
const samlFormRef = useTemplateRef<InstanceType<typeof SamlSettingsForm>>('samlForm');

/** The `sso-login` switch of the form. On for a source that holds the SSO login. */
const ssoLoginOn = ref(false);

const canManageSso = computed(
	() => rbacStore.hasScope('oidc:manage') || rbacStore.hasScope('saml:manage'),
);

/** Which SSO settings form belongs to this source. A new SSO login on OAuth2 is OIDC. */
const ssoProtocol = computed<'oidc' | 'saml' | null>(() => {
	const current = source.value;
	if (!current) return null;
	if (current.config.login?.oidc) return 'oidc';
	if (current.type === 'saml' || current.config.login?.saml) return 'saml';
	return current.type === 'oauth2' && ssoStore.isEnterpriseOidcEnabled ? 'oidc' : null;
});

const showSsoSettings = computed(
	() => isEditing.value && ssoLoginOn.value && canManageSso.value && ssoProtocol.value !== null,
);

/** The other source that holds the SSO login of this protocol, which a save here takes it from. */
const otherSsoSource = computed(() => {
	const current = source.value;
	const protocol = ssoProtocol.value;
	if (!current || !protocol || current.config.login?.[protocol]) return undefined;
	return store.sources.find((item) => item.id !== current.id && item.config.login?.[protocol]);
});

/** Starting values for an OIDC login on a source that does not hold one yet. */
const oidcPrefill = computed(() => {
	const current = source.value;
	if (!current || current.config.login?.oidc || !draft.value) return undefined;
	const authentication = current.config.authentication;
	const metadataUrl =
		authentication.type === 'oauth2' ? authentication.discovery.metadataUrl : undefined;
	return {
		discoveryEndpoint:
			metadataUrl ?? `${current.issuer.replace(/\/$/, '')}/.well-known/openid-configuration`,
	};
});

const activeSsoForm = computed(() =>
	ssoProtocol.value === 'oidc' ? oidcFormRef.value : samlFormRef.value,
);
const ssoHasUnsavedChanges = computed(
	() => showSsoSettings.value && Boolean(activeSsoForm.value?.hasUnsavedChanges),
);

const isSaving = ref(false);
const isChecking = ref(false);
const isDeleting = ref(false);
const showDeleteDialog = ref(false);
const showDiscoveryDialog = ref(false);

const isSourceDirty = computed(
	() =>
		!!draft.value &&
		!!source.value &&
		JSON.stringify(draft.value) !== JSON.stringify(toDraft(source.value)),
);
const isDirty = computed(() => isSourceDirty.value || ssoHasUnsavedChanges.value);

/** The SSO settings set their own client. The open form wins over the stored login. */
const ssoUsesOwnClient = computed(() =>
	showSsoSettings.value
		? !!oidcFormRef.value?.usesOwnClient
		: !!source.value?.config.login?.oidc?.clientId,
);
// A SAML login does not use the OAuth client, so only an OIDC login can need it.
const ssoNeedsClient = computed(() => ssoLoginOn.value && ssoProtocol.value === 'oidc');
const clientMissing = computed(
	() =>
		!!draft.value &&
		!!source.value &&
		isConfigEditable(source.value) &&
		isClientMissing(draft.value, ssoNeedsClient.value, ssoUsesOwnClient.value),
);

function startEditing() {
	if (!source.value) return;
	draft.value = toDraft(source.value);
	ssoLoginOn.value = holdsSsoLogin(source.value);
	// The form warns when another source holds the SSO login, so it needs every source.
	if (store.sources.length < 2) void store.fetchSources().catch(() => {});
}

function stopEditing() {
	draft.value = null;
}

async function save() {
	if (!source.value || !draft.value) return;
	isSaving.value = true;
	try {
		const current = source.value;
		const next = draft.value;
		if (isSourceDirty.value) {
			source.value = await store.updateSource(current.id, {
				...(next.name.trim() !== current.name && { name: next.name.trim() }),
				...(next.issuer.trim() !== current.issuer && { issuer: next.issuer.trim() }),
				...(isConfigEditable(current) && { config: toConfigPayload(next, current) }),
			});
		}
		// The SSO form saves through the SSO settings, which write the login onto this source.
		if (ssoHasUnsavedChanges.value) {
			const saved = await activeSsoForm.value?.onSave();
			if (!saved) return;
			source.value = await store.fetchSource(current.id);
		} else {
			showMessage({ type: 'success', title: i18n.baseText('settings.trustedSources.saved') });
		}
		draft.value = null;
	} catch (error) {
		showError(error, i18n.baseText('settings.trustedSources.saveError'));
	} finally {
		isSaving.value = false;
	}
}

async function checkNow() {
	if (!source.value) return;
	isChecking.value = true;
	try {
		source.value = await store.checkSource(source.value.id);
	} catch (error) {
		showError(error, i18n.baseText('settings.trustedSources.checkError'));
	} finally {
		isChecking.value = false;
	}
}

async function confirmDelete() {
	if (!source.value) return;
	isDeleting.value = true;
	try {
		await store.deleteSource(source.value.id);
		showDeleteDialog.value = false;
		showMessage({ type: 'success', title: i18n.baseText('settings.trustedSources.deleted') });
		await goBack();
	} catch (error) {
		showError(error, i18n.baseText('settings.trustedSources.deleteError'));
	} finally {
		isDeleting.value = false;
	}
}

type Row = { label: string; value: string | undefined };

const dash = '—';

const formatDate = (value: string | null | undefined) =>
	value ? new Date(value).toLocaleString(rootStore.defaultLocale) : dash;

const onOff = (value: boolean) =>
	i18n.baseText(value ? 'settings.trustedSources.on' : 'settings.trustedSources.off');

const list = (values: string[] | undefined) => (values?.length ? values.join(', ') : dash);

const authenticationRows = computed<Row[]>(() => {
	const authentication = source.value?.config.authentication;
	if (!authentication) return [];
	if (authentication.type === 'saml') {
		return [
			{
				label: i18n.baseText('settings.trustedSources.authentication.metadataUrl'),
				value: authentication.metadataUrl ?? dash,
			},
			{
				label: i18n.baseText('settings.trustedSources.authentication.loginBinding'),
				value: authentication.loginBinding,
			},
			{
				label: i18n.baseText('settings.trustedSources.authentication.acsBinding'),
				value: authentication.acsBinding,
			},
		];
	}
	const { discovery, keys, client } = authentication;
	return [
		{
			label: i18n.baseText('settings.trustedSources.authentication.discoveryMode'),
			value: discovery.mode,
		},
		{
			label: i18n.baseText('settings.trustedSources.authentication.metadataUrl'),
			value: discovery.metadataUrl ?? dash,
		},
		{
			label: i18n.baseText('settings.trustedSources.authentication.keys'),
			value: keys.kind,
		},
		{
			label: i18n.baseText('settings.trustedSources.authentication.tokenTypes'),
			value: list(authentication.allowedTokenTypes),
		},
		{
			label: i18n.baseText('settings.trustedSources.authentication.clientId'),
			value: client?.kind === 'registered' ? client.clientId : dash,
		},
	];
});

const identityRows = computed<Row[]>(() => {
	const identity = source.value?.config.identity;
	if (!identity) return [];
	const provision = identity.provision.person ?? identity.provision.human ?? 'off';
	return [
		{ label: i18n.baseText('settings.trustedSources.identity.subject'), value: identity.subject },
		{
			label: i18n.baseText('settings.trustedSources.identity.linkByEmail'),
			value: identity.linkByEmail,
		},
		{ label: i18n.baseText('settings.trustedSources.identity.provision'), value: provision },
		{
			label: i18n.baseText('settings.trustedSources.identity.roleMapping'),
			value: identity.roleMapping.mode,
		},
	];
});

const loginRows = computed<Row[]>(() => {
	const login = source.value?.config.login;
	if (!login) return [];
	const rows: Row[] = [];
	if (login.oidc) {
		rows.push(
			{
				label: i18n.baseText('settings.trustedSources.login.protocol'),
				value: i18n.baseText('settings.trustedSources.login.oidc'),
			},
			{
				label: i18n.baseText('settings.trustedSources.login.enabled'),
				value: onOff(login.enabled),
			},
			{
				label: i18n.baseText('settings.trustedSources.login.clientId'),
				value: login.oidc.clientId,
			},
			{
				label: i18n.baseText('settings.trustedSources.login.discoveryEndpoint'),
				value: login.oidc.discoveryEndpoint,
			},
		);
	}
	if (login.saml) {
		rows.push(
			{
				label: i18n.baseText('settings.trustedSources.login.protocol'),
				value: i18n.baseText('settings.trustedSources.login.saml'),
			},
			{
				label: i18n.baseText('settings.trustedSources.login.enabled'),
				value: onOff(login.saml.enabled),
			},
			{
				label: i18n.baseText('settings.trustedSources.login.label'),
				value: login.saml.loginLabel,
			},
		);
	}
	return rows;
});

type SurfaceRow = {
	id: string;
	label: string;
	description: string;
	on: boolean;
	audiences: string;
};

const surfaceRows = computed<SurfaceRow[]>(() =>
	TRUSTED_SOURCE_SURFACES.map(({ id, labelKey, descriptionKey }) => {
		const surface = source.value?.config.surfaces[id];
		return {
			id,
			label: i18n.baseText(labelKey),
			description: i18n.baseText(descriptionKey),
			on: surface !== undefined,
			audiences: surface?.audiences?.join(', ') ?? '',
		};
	}),
);

const surfaceHeaders = computed<Array<TableHeader<SurfaceRow>>>(() => [
	{
		title: i18n.baseText('settings.trustedSources.surfaces.column.surface'),
		key: 'label',
		minWidth: 260,
		disableSort: true,
	},
	{
		title: i18n.baseText('settings.trustedSources.surfaces.column.state'),
		key: 'on',
		width: 100,
		disableSort: true,
	},
	{
		title: i18n.baseText('settings.trustedSources.surfaces.column.audiences'),
		key: 'audiences',
		minWidth: 220,
		disableSort: true,
	},
]);

async function goBack() {
	await router.push({ name: VIEWS.TRUSTED_SOURCES_SETTINGS });
}

onMounted(async () => {
	documentTitle.set(i18n.baseText('settings.trustedSources.title'));
	try {
		source.value = await store.fetchSource(props.id);
	} catch (error) {
		if (error instanceof ResponseError && error.httpStatusCode === 404) {
			notFound.value = true;
		} else {
			showError(error, i18n.baseText('settings.trustedSources.loadError'));
		}
	} finally {
		isLoading.value = false;
	}
});
</script>

<template>
	<N8nSettingsLayout
		full-width
		show-back
		:back-label="i18n.baseText('settings.trustedSources.back')"
		data-test-id="settings-trusted-source-detail"
		@back="goBack"
	>
		<N8nLoading2 v-if="isLoading" :rows="6" :shrink-last="false" />

		<N8nCallout
			v-else-if="notFound || !source"
			theme="warning"
			data-test-id="trusted-source-not-found"
		>
			{{ i18n.baseText('settings.trustedSources.notFound') }}
		</N8nCallout>

		<template v-else>
			<N8nSettingsPageHeader
				:title="source.name"
				:description="source.issuer"
				:show-docs-link="false"
			>
				<template #titleTrailing>
					<N8nPreviewBadge size="xsmall" />
					<N8nBadge v-if="holdsSsoLogin(source)" variant="primary">
						{{ i18n.baseText('settings.trustedSources.ssoLogin.badge') }}
					</N8nBadge>
				</template>
			</N8nSettingsPageHeader>

			<div v-if="!isEditing" :class="$style.actions">
				<N8nButton
					v-if="canUpdate"
					variant="outline"
					icon="pen"
					data-test-id="trusted-source-edit"
					data-attr="trusted-source-edit"
					@click="startEditing"
				>
					{{ i18n.baseText('settings.trustedSources.edit') }}
				</N8nButton>
				<N8nButton
					v-if="canUpdate"
					variant="outline"
					icon="refresh-cw"
					:loading="isChecking"
					data-test-id="trusted-source-check"
					data-attr="trusted-source-check"
					@click="checkNow"
				>
					{{ i18n.baseText('settings.trustedSources.checkNow') }}
				</N8nButton>
				<N8nButton
					v-if="canDelete"
					variant="outline"
					icon="trash-2"
					data-test-id="trusted-source-delete"
					data-attr="trusted-source-delete"
					@click="showDeleteDialog = true"
				>
					{{ i18n.baseText('generic.delete') }}
				</N8nButton>
			</div>

			<N8nCallout
				v-if="holdsSsoLogin(source)"
				theme="info"
				data-test-id="trusted-source-sso-callout"
			>
				{{ i18n.baseText('settings.trustedSources.ssoManaged') }}
				<template v-if="canOpenSsoSettings" #actions>
					<N8nLink
						:to="{ name: VIEWS.SSO_SETTINGS }"
						size="small"
						data-test-id="trusted-source-sso-link"
					>
						{{ i18n.baseText('settings.trustedSources.ssoManaged.link') }}
					</N8nLink>
				</template>
			</N8nCallout>

			<div :class="$style.statusBar" data-test-id="trusted-source-status-line">
				<TrustedSourceStatus :status="source.status" :last-error="null" />
				<N8nText size="small" color="text-light">
					{{ i18n.baseText('settings.trustedSources.lastChecked') }}
					{{ formatDate(source.lastCheckedAt) }}
				</N8nText>
				<N8nButton
					variant="ghost"
					size="small"
					icon="info"
					data-test-id="trusted-source-discovery-open"
					data-attr="trusted-source-discovery-open"
					@click="showDiscoveryDialog = true"
				>
					{{ i18n.baseText('settings.trustedSources.discovered.open') }}
				</N8nButton>
			</div>

			<N8nCallout v-if="source.lastError" theme="danger" data-test-id="trusted-source-last-error">
				{{ source.lastError }}
			</N8nCallout>

			<template v-if="isEditing && draft">
				<N8nCallout v-if="!isConfigEditable(source)" theme="info">
					{{ i18n.baseText('settings.trustedSources.form.samlReadOnly') }}
				</N8nCallout>
				<TrustedSourceForm
					v-model="draft"
					:holds-sso-login="holdsSsoLogin(source)"
					:sso-uses-own-client="ssoUsesOwnClient || ssoProtocol !== 'oidc'"
					:config-editable="isConfigEditable(source)"
					:disabled="isSaving"
					:sso-login-switchable="canManageSso && ssoProtocol !== null"
					v-model:sso-login="ssoLoginOn"
				/>

				<section
					v-if="showSsoSettings"
					:class="$style.section"
					data-test-id="trusted-source-sso-settings"
				>
					<N8nHeading tag="h2" size="medium" bold>
						{{ i18n.baseText('settings.trustedSources.login.title') }}
					</N8nHeading>
					<N8nText size="small" color="text-light">
						{{ i18n.baseText('settings.trustedSources.sso.description') }}
					</N8nText>
					<N8nCallout v-if="otherSsoSource" theme="warning" data-test-id="trusted-source-sso-move">
						{{
							i18n.baseText('settings.trustedSources.sso.moves', {
								interpolate: { name: otherSsoSource.name },
							})
						}}
					</N8nCallout>
					<OidcSettingsForm v-if="ssoProtocol === 'oidc'" ref="oidcForm" :prefill="oidcPrefill" />
					<SamlSettingsForm v-else ref="samlForm" />
					<div>
						<N8nButton
							variant="outline"
							:disabled="!activeSsoForm?.isTestEnabled"
							data-test-id="trusted-source-sso-test"
							@click="activeSsoForm?.onTest()"
						>
							{{ i18n.baseText('settings.sso.settings.test') }}
						</N8nButton>
					</div>
				</section>
				<N8nSettingsSaveBar
					floating
					:message="i18n.baseText('settings.trustedSources.form.unsaved')"
					:save-label="i18n.baseText('generic.save')"
					:discard-label="i18n.baseText('generic.cancel')"
					:saving="isSaving"
					:save-disabled="!isDirty || !draft.name.trim() || !draft.issuer.trim() || clientMissing"
					data-test-id="trusted-source-save-bar"
					@save="save"
					@discard="stopEditing"
				/>
			</template>

			<template v-else>
				<section :class="$style.section" data-test-id="trusted-source-surfaces-matrix">
					<N8nHeading tag="h2" size="medium" bold>
						{{ i18n.baseText('settings.trustedSources.surfaces.title') }}
					</N8nHeading>
					<N8nText size="small" color="text-light">
						{{ i18n.baseText('settings.trustedSources.surfaces.description') }}
					</N8nText>
					<N8nDataTableServer
						:headers="surfaceHeaders"
						:items="surfaceRows"
						:items-length="surfaceRows.length"
						:pagination="false"
					>
						<template #[`item.label`]="{ item }">
							<div :class="$style.surfaceName">
								<N8nText size="small" color="text-dark">{{ item.label }}</N8nText>
								<N8nText size="xsmall" color="text-light">{{ item.description }}</N8nText>
							</div>
						</template>
						<template #[`item.on`]="{ item }">
							<span :class="$style.state" :data-test-id="`trusted-source-surface-${item.id}`">
								<N8nIcon
									:icon="item.on ? 'circle-check' : 'circle-minus'"
									:color="item.on ? 'success' : 'text-light'"
									size="medium"
								/>
								<N8nText size="small" :color="item.on ? 'text-dark' : 'text-light'">
									{{ onOff(item.on) }}
								</N8nText>
							</span>
						</template>
						<template #[`item.audiences`]="{ item }">
							<N8nText size="small" :color="item.audiences ? 'text-base' : 'text-light'">
								{{
									item.audiences ||
									(item.on && item.id !== 'sso-login'
										? i18n.baseText('settings.trustedSources.surfaces.defaultAudience')
										: dash)
								}}
							</N8nText>
						</template>
					</N8nDataTableServer>
				</section>

				<section :class="$style.section" data-test-id="trusted-source-authentication">
					<N8nHeading tag="h2" size="medium" bold>
						{{ i18n.baseText('settings.trustedSources.authentication.title') }}
					</N8nHeading>
					<dl :class="$style.rows">
						<template v-for="row in authenticationRows" :key="row.label">
							<dt :class="$style.rowLabel">
								<N8nText size="small" color="text-light">{{ row.label }}</N8nText>
							</dt>
							<dd :class="$style.rowValue">
								<N8nText size="small" color="text-dark">{{ row.value }}</N8nText>
							</dd>
						</template>
					</dl>
				</section>

				<section :class="$style.section" data-test-id="trusted-source-identity">
					<N8nHeading tag="h2" size="medium" bold>
						{{ i18n.baseText('settings.trustedSources.identity.title') }}
					</N8nHeading>
					<dl :class="$style.rows">
						<template v-for="row in identityRows" :key="row.label">
							<dt :class="$style.rowLabel">
								<N8nText size="small" color="text-light">{{ row.label }}</N8nText>
							</dt>
							<dd :class="$style.rowValue">
								<N8nText size="small" color="text-dark">{{ row.value }}</N8nText>
							</dd>
						</template>
					</dl>
				</section>

				<section
					v-if="loginRows.length"
					:class="$style.section"
					data-test-id="trusted-source-login"
				>
					<N8nHeading tag="h2" size="medium" bold>
						{{ i18n.baseText('settings.trustedSources.login.title') }}
					</N8nHeading>
					<dl :class="$style.rows">
						<template v-for="row in loginRows" :key="row.label + row.value">
							<dt :class="$style.rowLabel">
								<N8nText size="small" color="text-light">{{ row.label }}</N8nText>
							</dt>
							<dd :class="$style.rowValue">
								<N8nText size="small" color="text-dark">{{ row.value }}</N8nText>
							</dd>
						</template>
					</dl>
				</section>
			</template>

			<N8nAlertDialog
				:open="showDeleteDialog"
				:title="i18n.baseText('settings.trustedSources.delete.title')"
				:description="
					holdsSsoLogin(source)
						? i18n.baseText('settings.trustedSources.delete.ssoDescription', {
								interpolate: { name: source.name },
							})
						: i18n.baseText('settings.trustedSources.delete.description', {
								interpolate: { name: source.name },
							})
				"
				:action-label="i18n.baseText('generic.delete')"
				action-variant="destructive"
				:loading="isDeleting"
				@action="confirmDelete"
				@cancel="showDeleteDialog = false"
				@update:open="showDeleteDialog = $event"
			/>

			<TrustedSourceDiscoveryDialog
				v-if="showDiscoveryDialog"
				:source="source"
				@close="showDiscoveryDialog = false"
			/>
		</template>
	</N8nSettingsLayout>
</template>

<style lang="scss" module>
.actions {
	display: flex;
	flex-wrap: wrap;
	gap: var(--spacing--xs);
}

.section {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--xs);
	width: 100%;
}

.statusBar {
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	gap: var(--spacing--sm);
}

.rows {
	display: grid;
	grid-template-columns: minmax(10rem, max-content) 1fr;
	gap: var(--spacing--3xs) var(--spacing--md);
	margin: 0;
}

.rowLabel,
.rowValue {
	margin: 0;
	min-width: 0;
	overflow-wrap: anywhere;
}

.surfaceName {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--5xs);
	padding-block: var(--spacing--3xs);
}

.state {
	display: inline-flex;
	align-items: center;
	gap: var(--spacing--3xs);
}
</style>
