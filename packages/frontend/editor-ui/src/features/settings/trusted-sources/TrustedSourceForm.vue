<script lang="ts" setup>
import { computed } from 'vue';
import { useI18n } from '@n8n/i18n';
import {
	N8nHeading,
	N8nIcon,
	N8nInput,
	N8nInputLabel,
	N8nSelect2,
	N8nSwitch2,
	N8nText,
} from '@n8n/design-system';

import { useRootStore } from '@n8n/stores/useRootStore';

import CopyInput from '@/app/components/CopyInput.vue';
import { useSSOStore } from '@/features/settings/sso/sso.store';

import type { TrustedSourceDraft } from './trusted-sources.utils';
import { TRUSTED_SOURCE_SURFACES, isClientRequired } from './trusted-sources.utils';

const props = withDefaults(
	defineProps<{
		/** The SSO settings own the issuer and the `sso-login` surface of this source. */
		holdsSsoLogin?: boolean;
		/** `false` for a SAML source: only its name can change here. */
		configEditable?: boolean;
		/** The SSO settings set their own client, so the SSO login does not need the source client. */
		ssoUsesOwnClient?: boolean;
		/** Whether the `sso-login` switch can be used here. Without it the row only shows the state. */
		ssoLoginSwitchable?: boolean;
		/** Hides the identity rules, to keep the create dialog short. */
		compact?: boolean;
		disabled?: boolean;
	}>(),
	{ configEditable: true },
);

const draft = defineModel<TrustedSourceDraft>({ required: true });
/** The `sso-login` switch. The SSO login settings save it, not the trusted-source save. */
const ssoLogin = defineModel<boolean>('ssoLogin', { default: false });

const i18n = useI18n();

const linkByEmailItems = computed(() => [
	{ value: 'off', label: i18n.baseText('settings.trustedSources.form.linkByEmail.off') },
	{
		value: 'verified-only',
		label: i18n.baseText('settings.trustedSources.form.linkByEmail.verified-only'),
	},
	{ value: 'any', label: i18n.baseText('settings.trustedSources.form.linkByEmail.any') },
]);

const provisionItems = computed(() => [
	{ value: 'off', label: i18n.baseText('settings.trustedSources.form.provision.off') },
	{ value: 'jit', label: i18n.baseText('settings.trustedSources.form.provision.jit') },
]);

const roleMappingItems = computed(() => [
	{ value: 'off', label: i18n.baseText('settings.trustedSources.form.roleMapping.off') },
	{
		value: 'on-provision',
		label: i18n.baseText('settings.trustedSources.form.roleMapping.on-provision'),
	},
	{
		value: 'continuous',
		label: i18n.baseText('settings.trustedSources.form.roleMapping.continuous'),
	},
]);

const roleItems = computed(() => [
	{ value: 'global:member', label: i18n.baseText('settings.trustedSources.form.role.member') },
	{ value: 'global:admin', label: i18n.baseText('settings.trustedSources.form.role.admin') },
]);

const ssoStore = useSSOStore();
const rootStore = useRootStore();

const clientRequired = computed(
	() =>
		props.configEditable && isClientRequired(draft.value, ssoLogin.value, props.ssoUsesOwnClient),
);
const clientMissing = computed(() => clientRequired.value && !draft.value.clientId.trim());

// The SSO settings know the SSO callback. The trigger callback is its sibling under the REST path.
const ssoCallbackUrl = computed(
	() =>
		ssoStore.oidc.callbackUrl ||
		`${rootStore.urlBaseEditor.replace(/\/$/, '')}/rest/sso/oidc/callback`,
);
const triggerCallbackUrl = computed(() =>
	ssoCallbackUrl.value.replace(/\/sso\/oidc\/callback$/, '/oauth2/trigger-callback'),
);

const configDisabled = computed(() => props.disabled || !props.configEditable);

function update<K extends keyof TrustedSourceDraft>(key: K, value: TrustedSourceDraft[K]) {
	draft.value = { ...draft.value, [key]: value };
}

function updateSurface(
	id: keyof TrustedSourceDraft['surfaces'],
	change: { on?: boolean; audiences?: string },
) {
	draft.value = {
		...draft.value,
		surfaces: { ...draft.value.surfaces, [id]: { ...draft.value.surfaces[id], ...change } },
	};
}

// JIT needs email linking and a role mapping, so picking it fills both in, as the API requires.
function onProvision(value: string | number | undefined) {
	if (value !== 'jit' && value !== 'off') return;
	const next = { ...draft.value, provision: value };
	if (value === 'jit') {
		if (next.linkByEmail === 'off') next.linkByEmail = 'verified-only';
		if (next.roleMappingMode === 'off') next.roleMappingMode = 'on-provision';
		if (!next.fallbackInstanceRole) next.fallbackInstanceRole = 'global:member';
	}
	draft.value = next;
}

function onRoleMapping(value: string | number | undefined) {
	if (value !== 'off' && value !== 'on-provision' && value !== 'continuous') return;
	const next = { ...draft.value, roleMappingMode: value };
	if (value !== 'off' && !next.fallbackInstanceRole) next.fallbackInstanceRole = 'global:member';
	draft.value = next;
}
</script>

<template>
	<div :class="$style.form" data-test-id="trusted-source-form">
		<section :class="$style.section">
			<N8nHeading tag="h2" size="medium" bold>
				{{ i18n.baseText('settings.trustedSources.form.general') }}
			</N8nHeading>
			<N8nInputLabel
				:label="i18n.baseText('settings.trustedSources.form.name')"
				input-name="trusted-source-name"
				required
			>
				<N8nInput
					id="trusted-source-name"
					:model-value="draft.name"
					:disabled="disabled"
					data-test-id="trusted-source-form-name"
					@update:model-value="update('name', String($event ?? ''))"
				/>
			</N8nInputLabel>
			<N8nInputLabel
				:label="i18n.baseText('settings.trustedSources.form.issuer')"
				:tooltip-text="i18n.baseText('settings.trustedSources.form.issuer.hint')"
				input-name="trusted-source-issuer"
				required
			>
				<N8nInput
					id="trusted-source-issuer"
					:model-value="draft.issuer"
					:disabled="disabled || holdsSsoLogin || !configEditable"
					placeholder="https://idp.example.com/realms/acme"
					data-test-id="trusted-source-form-issuer"
					@update:model-value="update('issuer', String($event ?? ''))"
				/>
			</N8nInputLabel>
			<N8nText v-if="holdsSsoLogin" size="small" color="text-light">
				{{ i18n.baseText('settings.trustedSources.form.issuer.sso') }}
			</N8nText>
		</section>

		<section :class="$style.section" data-test-id="trusted-source-form-surfaces">
			<N8nHeading tag="h2" size="medium" bold>
				{{ i18n.baseText('settings.trustedSources.surfaces.title') }}
			</N8nHeading>
			<N8nText size="small" color="text-light">
				{{ i18n.baseText('settings.trustedSources.form.surfaces.description') }}
			</N8nText>
			<div :class="$style.surfaces">
				<div
					v-for="surface in TRUSTED_SOURCE_SURFACES"
					:key="surface.id"
					:class="$style.surface"
					:data-test-id="`trusted-source-form-surface-${surface.id}`"
				>
					<div :class="$style.surfaceName">
						<N8nText size="small" color="text-dark" bold>{{
							i18n.baseText(surface.labelKey)
						}}</N8nText>
						<N8nText size="xsmall" color="text-light">
							{{ i18n.baseText(surface.descriptionKey) }}
						</N8nText>
					</div>
					<template v-if="surface.id === 'sso-login' && ssoLoginSwitchable">
						<N8nSwitch2
							:model-value="ssoLogin"
							:disabled="disabled || holdsSsoLogin"
							:aria-label="i18n.baseText(surface.labelKey)"
							data-test-id="trusted-source-form-surface-sso-login-toggle"
							@update:model-value="ssoLogin = Boolean($event)"
						/>
						<N8nText size="small" color="text-light">
							{{ i18n.baseText('settings.trustedSources.form.ssoLogin.below') }}
						</N8nText>
					</template>
					<template v-else-if="surface.id === 'sso-login'">
						<span :class="$style.locked">
							<N8nIcon icon="lock" size="small" color="text-light" />
							<N8nText size="small" color="text-light">
								{{
									holdsSsoLogin
										? i18n.baseText('settings.trustedSources.form.ssoLogin.on')
										: i18n.baseText('settings.trustedSources.form.ssoLogin.off')
								}}
							</N8nText>
						</span>
						<span />
					</template>
					<template v-else>
						<N8nSwitch2
							:model-value="draft.surfaces[surface.id].on"
							:disabled="configDisabled"
							:aria-label="i18n.baseText(surface.labelKey)"
							:data-test-id="`trusted-source-form-surface-${surface.id}-toggle`"
							@update:model-value="updateSurface(surface.id, { on: Boolean($event) })"
						/>
						<N8nInput
							:model-value="draft.surfaces[surface.id].audiences"
							:disabled="configDisabled || !draft.surfaces[surface.id].on"
							:placeholder="i18n.baseText('settings.trustedSources.form.audiences.placeholder')"
							size="small"
							:aria-label="i18n.baseText('settings.trustedSources.surfaces.column.audiences')"
							:data-test-id="`trusted-source-form-surface-${surface.id}-audiences`"
							@update:model-value="updateSurface(surface.id, { audiences: String($event ?? '') })"
						/>
					</template>
				</div>
			</div>
		</section>

		<section :class="$style.section">
			<N8nHeading tag="h2" size="medium" bold>
				{{ i18n.baseText('settings.trustedSources.authentication.title') }}
			</N8nHeading>
			<N8nInputLabel
				:label="i18n.baseText('settings.trustedSources.authentication.tokenTypes')"
				:tooltip-text="i18n.baseText('settings.trustedSources.form.tokenTypes.hint')"
				input-name="trusted-source-token-types"
			>
				<N8nInput
					id="trusted-source-token-types"
					:model-value="draft.tokenTypes"
					:disabled="configDisabled"
					data-test-id="trusted-source-form-token-types"
					@update:model-value="update('tokenTypes', String($event ?? ''))"
				/>
			</N8nInputLabel>
			<div :class="$style.grid">
				<N8nInputLabel
					:label="i18n.baseText('settings.trustedSources.authentication.clientId')"
					input-name="trusted-source-client-id"
					:required="clientRequired"
				>
					<N8nInput
						id="trusted-source-client-id"
						:model-value="draft.clientId"
						:disabled="configDisabled"
						data-test-id="trusted-source-form-client-id"
						@update:model-value="update('clientId', String($event ?? ''))"
					/>
				</N8nInputLabel>
				<N8nInputLabel
					:label="i18n.baseText('settings.trustedSources.form.clientSecret')"
					input-name="trusted-source-client-secret"
				>
					<N8nInput
						id="trusted-source-client-secret"
						:model-value="draft.clientSecret"
						:disabled="configDisabled"
						type="password"
						autocomplete="new-password"
						data-test-id="trusted-source-form-client-secret"
						@update:model-value="update('clientSecret', String($event ?? ''))"
					/>
				</N8nInputLabel>
			</div>
			<N8nText
				v-if="clientMissing"
				size="small"
				color="danger"
				data-test-id="trusted-source-form-client-required"
			>
				{{
					draft.surfaces.trigger.on
						? i18n.baseText('settings.trustedSources.form.clientId.requiredTrigger')
						: i18n.baseText('settings.trustedSources.form.clientId.requiredSso')
				}}
			</N8nText>
			<N8nText v-else size="small" color="text-light">
				{{ i18n.baseText('settings.trustedSources.form.clientId.hint') }}
			</N8nText>
			<div :class="$style.redirects" data-test-id="trusted-source-form-redirect-uris">
				<N8nText size="small" color="text-base">
					{{ i18n.baseText('settings.trustedSources.form.redirectUris') }}
				</N8nText>
				<CopyInput
					:label="i18n.baseText('settings.trustedSources.form.redirectUris.sso')"
					:value="ssoCallbackUrl"
					data-test-id="trusted-source-form-redirect-sso"
				/>
				<CopyInput
					:label="i18n.baseText('settings.trustedSources.form.redirectUris.trigger')"
					:value="triggerCallbackUrl"
					data-test-id="trusted-source-form-redirect-trigger"
				/>
			</div>
		</section>

		<section v-if="!compact" :class="$style.section">
			<N8nHeading tag="h2" size="medium" bold>
				{{ i18n.baseText('settings.trustedSources.identity.title') }}
			</N8nHeading>
			<N8nText size="small" color="text-light">
				{{ i18n.baseText('settings.trustedSources.form.identity.description') }}
			</N8nText>
			<div :class="$style.grid">
				<N8nInputLabel
					:label="i18n.baseText('settings.trustedSources.identity.linkByEmail')"
					input-name="trusted-source-link-by-email"
				>
					<N8nSelect2
						id="trusted-source-link-by-email"
						:model-value="draft.linkByEmail"
						:items="linkByEmailItems"
						:disabled="configDisabled"
						data-test-id="trusted-source-form-link-by-email"
						@update:model-value="
							update('linkByEmail', ($event ?? 'off') as TrustedSourceDraft['linkByEmail'])
						"
					/>
				</N8nInputLabel>
				<N8nInputLabel
					:label="i18n.baseText('settings.trustedSources.identity.provision')"
					input-name="trusted-source-provision"
				>
					<N8nSelect2
						id="trusted-source-provision"
						:model-value="draft.provision"
						:items="provisionItems"
						:disabled="configDisabled"
						data-test-id="trusted-source-form-provision"
						@update:model-value="onProvision"
					/>
				</N8nInputLabel>
				<N8nInputLabel
					:label="i18n.baseText('settings.trustedSources.identity.roleMapping')"
					input-name="trusted-source-role-mapping"
				>
					<N8nSelect2
						id="trusted-source-role-mapping"
						:model-value="draft.roleMappingMode"
						:items="roleMappingItems"
						:disabled="configDisabled"
						data-test-id="trusted-source-form-role-mapping"
						@update:model-value="onRoleMapping"
					/>
				</N8nInputLabel>
				<N8nInputLabel
					v-if="draft.roleMappingMode !== 'off'"
					:label="i18n.baseText('settings.trustedSources.form.fallbackRole')"
					input-name="trusted-source-fallback-role"
				>
					<N8nSelect2
						id="trusted-source-fallback-role"
						:model-value="draft.fallbackInstanceRole"
						:items="roleItems"
						:disabled="configDisabled"
						data-test-id="trusted-source-form-fallback-role"
						@update:model-value="update('fallbackInstanceRole', String($event ?? ''))"
					/>
				</N8nInputLabel>
			</div>
		</section>
	</div>
</template>

<style lang="scss" module>
.form {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--lg);
	width: 100%;
}

.section {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--xs);
}

.surfaces {
	display: flex;
	flex-direction: column;
	border: var(--border);
	border-radius: var(--radius);
}

.surface {
	display: grid;
	grid-template-columns: minmax(14rem, 1fr) auto minmax(12rem, 1fr);
	align-items: center;
	gap: var(--spacing--sm);
	padding: var(--spacing--xs) var(--spacing--sm);

	& + & {
		border-top: var(--border);
	}
}

.surfaceName {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--5xs);
}

.locked {
	display: inline-flex;
	align-items: center;
	gap: var(--spacing--4xs);
}

.redirects {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--2xs);
}

.grid {
	display: grid;
	grid-template-columns: repeat(auto-fit, minmax(14rem, 1fr));
	gap: var(--spacing--sm);
}
</style>
