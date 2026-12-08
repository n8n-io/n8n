<script lang="ts" setup>
import { computed, ref, useTemplateRef } from 'vue';
import { useI18n } from '@n8n/i18n';
import { useToast } from '@n8n/composables/useToast';
import { useRBACStore } from '@n8n/stores/rbac.store';
import {
	N8nButton,
	N8nCallout,
	N8nDialog,
	N8nDialogBody,
	N8nDialogFooter,
	N8nHeading,
	N8nText,
} from '@n8n/design-system';

import OidcSettingsForm from '@/features/settings/sso/components/OidcSettingsForm.vue';
import { useSSOStore } from '@/features/settings/sso/sso.store';

import TrustedSourceForm from './TrustedSourceForm.vue';
import { useTrustedSourcesStore } from './trusted-sources.store';
import type { TrustedSource } from './trusted-sources.types';
import {
	DEFAULT_TOKEN_TYPES,
	EDITABLE_SURFACES,
	isClientMissing,
	toConfigPayload,
	type TrustedSourceDraft,
} from './trusted-sources.utils';

const emit = defineEmits<{ close: []; created: [source: TrustedSource] }>();

const i18n = useI18n();
const store = useTrustedSourcesStore();
const { showError } = useToast();
const rbacStore = useRBACStore();
const ssoStore = useSSOStore();
const oidcFormRef = useTemplateRef<InstanceType<typeof OidcSettingsForm>>('oidcForm');

/** A new source is OAuth2, so its SSO login is OIDC. */
const canSetUpSso = computed(
	() => ssoStore.isEnterpriseOidcEnabled && rbacStore.hasScope('oidc:manage'),
);
const ssoLoginOn = ref(false);
const showSsoSettings = computed(() => canSetUpSso.value && ssoLoginOn.value);

/** The source that holds the OIDC login now, which this save takes it from. */
const otherSsoSource = computed(() => store.sources.find((item) => item.config.login?.oidc));

// Read once when the switch is turned on, so the issuer is usually typed by then.
const oidcPrefill = computed(() => ({
	discoveryEndpoint: draft.value.issuer.trim()
		? `${draft.value.issuer.trim().replace(/\/$/, '')}/.well-known/openid-configuration`
		: '',
}));

// A new source is on for triggers only, the surface the demo shows first.
const draft = ref<TrustedSourceDraft>({
	name: '',
	issuer: '',
	surfaces: Object.fromEntries(
		EDITABLE_SURFACES.map((id) => [id, { on: id === 'trigger', audiences: '' }]),
	) as TrustedSourceDraft['surfaces'],
	tokenTypes: DEFAULT_TOKEN_TYPES.join(', '),
	clientId: '',
	clientSecret: '',
	linkByEmail: 'verified-only',
	provision: 'off',
	roleMappingMode: 'off',
	fallbackInstanceRole: '',
});
const saving = ref(false);

const ssoUsesOwnClient = computed(
	() => showSsoSettings.value && !!oidcFormRef.value?.usesOwnClient,
);

const canSave = computed(
	() =>
		draft.value.name.trim() !== '' &&
		draft.value.issuer.trim() !== '' &&
		!isClientMissing(draft.value, showSsoSettings.value, ssoUsesOwnClient.value),
);

async function create() {
	if (!canSave.value) return;
	saving.value = true;
	try {
		const source = await store.createSource({
			name: draft.value.name.trim(),
			issuer: draft.value.issuer.trim(),
			config: toConfigPayload(draft.value),
		});
		// The SSO save finds the new source by its issuer and adds the login to it. A failed SSO
		// save keeps the source; its page shows the SSO form again.
		if (showSsoSettings.value) await oidcFormRef.value?.onSave();
		// Discovery runs on a schedule; check now so the new source is ready for the demo.
		emit('created', await store.checkSource(source.id).catch(() => source));
	} catch (error) {
		showError(error, i18n.baseText('settings.trustedSources.createError'));
	} finally {
		saving.value = false;
	}
}
</script>

<template>
	<N8nDialog
		open
		size="large"
		:header="i18n.baseText('settings.trustedSources.create.title')"
		data-test-id="trusted-source-create-dialog"
		@update:open="!$event && !saving && emit('close')"
	>
		<N8nDialogBody>
			<form id="create-trusted-source" :class="$style.body" @submit.prevent="create">
				<N8nText size="small" color="text-base">
					{{ i18n.baseText('settings.trustedSources.create.description') }}
				</N8nText>
				<TrustedSourceForm
					v-model="draft"
					v-model:sso-login="ssoLoginOn"
					:disabled="saving"
					:sso-login-switchable="canSetUpSso"
					:sso-uses-own-client="ssoUsesOwnClient"
				/>
				<section
					v-if="showSsoSettings"
					:class="$style.body"
					data-test-id="trusted-source-create-sso"
				>
					<N8nHeading tag="h2" size="medium" bold>
						{{ i18n.baseText('settings.trustedSources.login.title') }}
					</N8nHeading>
					<N8nText size="small" color="text-light">
						{{ i18n.baseText('settings.trustedSources.sso.description') }}
					</N8nText>
					<N8nCallout v-if="otherSsoSource" theme="warning">
						{{
							i18n.baseText('settings.trustedSources.sso.moves', {
								interpolate: { name: otherSsoSource.name },
							})
						}}
					</N8nCallout>
					<OidcSettingsForm ref="oidcForm" :prefill="oidcPrefill" />
				</section>
			</form>
		</N8nDialogBody>
		<N8nDialogFooter>
			<N8nButton variant="outline" :disabled="saving" @click="emit('close')">
				{{ i18n.baseText('generic.cancel') }}
			</N8nButton>
			<N8nButton
				type="submit"
				form="create-trusted-source"
				:disabled="!canSave"
				:loading="saving"
				data-test-id="trusted-source-create-save"
				data-attr="trusted-source-create-save"
			>
				{{ i18n.baseText('settings.trustedSources.create.action') }}
			</N8nButton>
		</N8nDialogFooter>
	</N8nDialog>
</template>

<style lang="scss" module>
.body {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--sm);
}
</style>
