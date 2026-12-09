<script lang="ts" setup>
import { computed, onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import { useI18n } from '@n8n/i18n';
import { ResponseError } from '@n8n/rest-api-client';
import { useRBACStore } from '@n8n/stores/rbac.store';
import { useRootStore } from '@n8n/stores/useRootStore';
import { useToast } from '@n8n/composables/useToast';
import {
	N8nBadge,
	N8nButton,
	N8nCallout,
	N8nCollapsiblePanel,
	N8nHeading,
	N8nIcon,
	N8nLoading2,
	N8nPreviewBadge,
	N8nSettingsLayout,
	N8nSettingsPageHeader,
	N8nText,
} from '@n8n/design-system';
import { N8nDataTableServer } from '@n8n/design-system/legacy';
import type { TableHeader } from '@n8n/design-system/legacy';

import { useDocumentTitle } from '@/app/composables/useDocumentTitle';
import { VIEWS } from '@/app/constants';
import { useSSOStore } from '@/features/settings/sso/sso.store';

import OidcSettingsForm from '@/features/settings/sso/components/OidcSettingsForm.vue';
import SamlSettingsForm from '@/features/settings/sso/components/SamlSettingsForm.vue';

import TrustedSourceConfigDialog from './TrustedSourceConfigDialog.vue';
import TrustedSourceDiscoveryDialog from './TrustedSourceDiscoveryDialog.vue';
import TrustedSourceStatus from './TrustedSourceStatus.vue';
import { useTrustedSourcesStore } from './trusted-sources.store';
import type { TrustedSource } from './trusted-sources.types';
import { TRUSTED_SOURCE_SURFACES, holdsSsoLogin } from './trusted-sources.utils';

const props = defineProps<{ id: string }>();

const i18n = useI18n();
const router = useRouter();
const documentTitle = useDocumentTitle();
const store = useTrustedSourcesStore();
const rootStore = useRootStore();
const rbacStore = useRBACStore();
const ssoStore = useSSOStore();
const { showError } = useToast();

const source = ref<TrustedSource | null>(null);
const isLoading = ref(true);
const notFound = ref(false);
const showDiscoveryDialog = ref(false);
const showConfigDialog = ref(false);
// Collapsed by default: the surfaces stay the focus of the page.
const ssoOpen = ref<Record<'oidc' | 'saml', boolean>>({ oidc: false, saml: false });

const canOpenSsoSettings = computed(() => rbacStore.hasScope('saml:manage'));

/** The SSO protocols whose settings this source holds, in the order the page shows them. */
const ssoProtocols = computed(() => {
	const login = source.value?.config.login;
	return [...(login?.oidc ? (['oidc'] as const) : []), ...(login?.saml ? (['saml'] as const) : [])];
});

const protocolLabel = (protocol: 'oidc' | 'saml') =>
	i18n.baseText(
		protocol === 'oidc'
			? 'settings.trustedSources.login.oidc'
			: 'settings.trustedSources.login.saml',
	);

const ssoLoginOn = (protocol: 'oidc' | 'saml') => {
	const login = source.value?.config.login;
	return protocol === 'oidc' ? !!login?.enabled : !!login?.saml?.enabled;
};

const isCurrentSignIn = (protocol: 'oidc' | 'saml') =>
	protocol === 'oidc' ? ssoStore.isDefaultAuthenticationOidc : ssoStore.isDefaultAuthenticationSaml;

async function openSsoSettings() {
	await router.push({ name: VIEWS.SSO_SETTINGS });
}

/** A source that holds the OIDC login is selected on a trigger to send visitors to the provider. */
const showTriggerOidcNote = computed(() => !!source.value?.config.login?.oidc);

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
	const { discovery, keys } = authentication;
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
				<N8nButton
					variant="ghost"
					size="small"
					icon="code"
					data-test-id="trusted-source-config-open"
					data-attr="trusted-source-config-open"
					@click="showConfigDialog = true"
				>
					{{ i18n.baseText('settings.trustedSources.config.open') }}
				</N8nButton>
			</div>

			<N8nCallout v-if="source.lastError" theme="danger" data-test-id="trusted-source-last-error">
				{{ source.lastError }}
			</N8nCallout>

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
				<N8nCallout
					v-if="showTriggerOidcNote"
					theme="info"
					data-test-id="trusted-source-trigger-oidc-note"
				>
					{{ i18n.baseText('settings.trustedSources.surfaces.triggerOidcNote') }}
				</N8nCallout>
			</section>

			<section
				v-for="protocol in ssoProtocols"
				:key="protocol"
				:class="[$style.section, $style.ssoSection]"
				:data-test-id="`trusted-source-sso-${protocol}`"
			>
				<N8nCollapsiblePanel v-model="ssoOpen[protocol]" :show-actions-on-hover="false">
					<template #title>
						<span :class="$style.ssoTitle">
							<N8nIcon icon="key-round" color="primary" />
							<N8nHeading tag="h2" size="medium" bold>
								{{
									i18n.baseText('settings.trustedSources.sso.title', {
										interpolate: { protocol: protocolLabel(protocol) },
									})
								}}
							</N8nHeading>
							<N8nBadge :variant="ssoLoginOn(protocol) ? 'success' : 'default'">
								{{
									i18n.baseText(
										ssoLoginOn(protocol)
											? 'settings.trustedSources.sso.loginOn'
											: 'settings.trustedSources.sso.loginOff',
									)
								}}
							</N8nBadge>
							<N8nBadge v-if="isCurrentSignIn(protocol)" variant="primary">
								{{ i18n.baseText('settings.trustedSources.sso.current') }}
							</N8nBadge>
						</span>
					</template>
					<template v-if="canOpenSsoSettings" #actions>
						<N8nButton
							variant="ghost"
							size="small"
							icon="pen"
							data-test-id="trusted-source-sso-edit"
							@click="openSsoSettings"
						>
							{{ i18n.baseText('settings.trustedSources.sso.edit') }}
						</N8nButton>
					</template>
					<div :class="$style.ssoBody">
						<N8nText size="small" color="text-light">
							{{ i18n.baseText('settings.trustedSources.sso.description') }}
						</N8nText>
						<template v-if="ssoOpen[protocol]">
							<OidcSettingsForm v-if="protocol === 'oidc'" read-only />
							<SamlSettingsForm v-else read-only />
						</template>
					</div>
				</N8nCollapsiblePanel>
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

			<TrustedSourceConfigDialog
				v-if="showConfigDialog"
				:source="source"
				@close="showConfigDialog = false"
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
.ssoSection {
	padding: var(--spacing--xs) var(--spacing--sm);
	border: var(--border);
	border-radius: var(--radius);
}

.ssoTitle {
	display: inline-flex;
	flex-wrap: wrap;
	align-items: center;
	gap: var(--spacing--2xs);
}

.ssoBody {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--sm);
	padding-top: var(--spacing--xs);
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
