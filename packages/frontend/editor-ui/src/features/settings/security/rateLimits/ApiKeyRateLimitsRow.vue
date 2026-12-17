<script setup lang="ts">
import { computed, ref, useId, watch } from 'vue';
import { useAsyncState } from '@vueuse/core';
import type {
	PublicApiRateLimitSettings,
	PublicApiRateLimitSettingsResponse,
} from '@n8n/api-types';
import {
	N8nSettingsRow,
	N8nSettingsRowConfigure,
	N8nText,
	N8nTooltip,
	N8nVisuallyHidden,
} from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { useToast } from '@n8n/composables/useToast';
import * as rateLimitSettingsApi from '@n8n/rest-api-client/api/public-api-rate-limit-settings';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useRootStore } from '@n8n/stores/useRootStore';

import ApiKeyRateLimitsDialog from './ApiKeyRateLimitsDialog.vue';
import { countActiveLimits } from './rateLimits';

const rootStore = useRootStore();
const settingsStore = useSettingsStore();
const i18n = useI18n();
const { showToast, showError } = useToast();

const emit = defineEmits<{
	loaded: [];
}>();

const lockedReasonId = `rate-limits-locked-reason-${useId()}`;
const isSaving = ref(false);
const dialogOpen = ref(false);

const { state } = useAsyncState(async () => {
	try {
		return await rateLimitSettingsApi.getPublicApiRateLimitSettings(rootStore.restApiContext);
	} catch (error) {
		showError(error, i18n.baseText('settings.security.rateLimits.error.load'));
		return undefined;
	}
}, undefined);

// The parent hides the Limits section until this row has content to show.
watch(
	() => Boolean(state.value),
	(isLoaded) => {
		if (isLoaded) emit('loaded');
	},
);

const settings = computed((): PublicApiRateLimitSettings | undefined => {
	if (!state.value) return undefined;
	const { defaults: _defaults, envManagedFields: _envManagedFields, ...values } = state.value;
	return values;
});

const areApiKeysDisabled = computed(() => !settingsStore.isPublicApiEnabled);
const isOffByEnv = computed(
	() => (state.value?.envManagedFields.includes('enabled') ?? false) && !settings.value?.enabled,
);
const isLocked = computed(() => areApiKeysDisabled.value || isOffByEnv.value);
const lockedReason = computed(() =>
	areApiKeysDisabled.value
		? i18n.baseText('settings.security.rateLimits.apiKeysDisabled')
		: i18n.baseText('settings.security.rateLimits.envLocked.off'),
);
const lockedLabel = computed(() =>
	areApiKeysDisabled.value
		? i18n.baseText('settings.security.rateLimits.apiKeysDisabled.label')
		: i18n.baseText('settings.security.rateLimits.envLocked.off.label'),
);

const limitCount = computed(() => {
	const count = settings.value ? countActiveLimits(settings.value) : 0;
	return i18n.baseText('settings.security.rateLimits.count', {
		adjustToNumber: count,
		interpolate: { count: String(count) },
	});
});

function successMessage(before: boolean, after: boolean) {
	if (before === after) return i18n.baseText('settings.security.rateLimits.success.saved');
	return after
		? i18n.baseText('settings.security.rateLimits.success.enabled')
		: i18n.baseText('settings.security.rateLimits.success.disabled');
}

async function save(next: PublicApiRateLimitSettings) {
	const wasEnabled = settings.value?.enabled ?? false;
	isSaving.value = true;
	try {
		const response: PublicApiRateLimitSettingsResponse =
			await rateLimitSettingsApi.updatePublicApiRateLimitSettings(rootStore.restApiContext, next);
		state.value = response;
		dialogOpen.value = false;
		showToast({
			type: 'success',
			title: successMessage(wasEnabled, response.enabled),
			message: '',
		});
	} catch (error) {
		showError(error, i18n.baseText('settings.security.rateLimits.error.save'));
	} finally {
		isSaving.value = false;
	}
}
</script>

<template>
	<template v-if="state && settings">
		<N8nSettingsRow
			clickable
			:disabled="isLocked"
			:title="i18n.baseText('settings.security.rateLimits.title')"
			:aria-describedby="isLocked ? lockedReasonId : undefined"
			data-test-id="rate-limits-row"
			data-attr="security-rate-limits-row"
			@click="dialogOpen = true"
		>
			<template #info>
				<N8nText bold :color="isLocked ? 'text-xlight' : undefined">
					{{ i18n.baseText('settings.security.rateLimits.title') }}
				</N8nText>
				<N8nText size="small" :color="isLocked ? 'text-xlight' : 'text-light'">
					{{ i18n.baseText('settings.security.rateLimits.description') }}
				</N8nText>
				<!-- The tooltip text is not in the page until a hover, so screen readers get the reason from here. -->
				<N8nVisuallyHidden
					v-if="isLocked"
					:id="lockedReasonId"
					data-test-id="rate-limits-locked-reason"
				>
					{{ lockedReason }}
				</N8nVisuallyHidden>
			</template>
			<template #action>
				<N8nTooltip :disabled="!isLocked" :content="lockedReason">
					<span :class="$style.action">
						<N8nText
							v-if="isLocked"
							size="small"
							color="text-light"
							data-test-id="rate-limits-locked-label"
						>
							{{ lockedLabel }}
						</N8nText>
						<N8nSettingsRowConfigure :value="limitCount" data-test-id="rate-limits-count" />
					</span>
				</N8nTooltip>
			</template>
		</N8nSettingsRow>

		<ApiKeyRateLimitsDialog
			v-model:open="dialogOpen"
			:settings="settings"
			:defaults="state.defaults"
			:env-managed-fields="state.envManagedFields"
			:saving="isSaving"
			@save="save"
		/>
	</template>
</template>

<style lang="scss" module>
.action {
	display: inline-flex;
	align-items: center;
	gap: var(--spacing--xs);
}
</style>
