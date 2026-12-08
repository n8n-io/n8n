<script setup lang="ts">
import type { PromotionSettings, UpdatePromotionSettingsDto } from '@n8n/api-types';
import { useToast } from '@n8n/composables/useToast';
import {
	N8nAlertDialog,
	N8nIcon,
	N8nPreviewBadge,
	N8nSelect2,
	N8nSettingsRow,
	N8nSettingsRowGroup,
	N8nSwitch,
	N8nText,
} from '@n8n/design-system';
import type { SelectOptionBase, SelectValue } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { useRootStore } from '@n8n/stores/useRootStore';
import { computed, onMounted, ref } from 'vue';

import { getPromotionSettings, updatePromotionSettings } from '../promotions.api';
import { fetchPromotionEnvironments } from '../promotionsSettings.api';

const i18n = useI18n();
const { showToast, showError } = useToast();
const rootStore = useRootStore();

// Stays empty when loading fails, so the controls never show a guessed value as saved.
const values = ref<PromotionSettings>();
const isSaving = ref(false);
const showDisableDialog = ref(false);
// True when a Promote environment, of the instance or of a project, uses Generic Git.
const hasGenericGitPromote = ref(false);
const disabled = computed(() => !values.value || isSaving.value);
const enabled = computed(() => values.value?.reviewsEnabled === true);

const requireApprovalOptions = computed<Array<SelectOptionBase<string>>>(() => [
	{
		value: 'whenConfigured',
		label: i18n.baseText('settings.promotions.reviews.requireApproval.option.whenConfigured'),
		icon: 'lock-unlocked',
	},
	{
		value: 'alwaysRequired',
		label: i18n.baseText('settings.promotions.reviews.requireApproval.option.alwaysRequired'),
		icon: 'lock',
	},
]);

onMounted(async () => {
	void fetchPromotionEnvironments(rootStore.publicApiContext)
		.then((environments) => {
			hasGenericGitPromote.value = environments.some(
				(environment) => environment.direction === 'promote' && environment.provider.type === 'git',
			);
		})
		.catch(() => {
			// The note is a hint only, so the card works without it.
		});
	try {
		values.value = await getPromotionSettings(rootStore.publicApiContext);
	} catch (error) {
		showError(error, i18n.baseText('settings.promotions.reviews.loadError'));
	}
});

async function persist(change: UpdatePromotionSettingsDto, successTitle: string) {
	if (!values.value) return;
	const previous = values.value;
	values.value = { ...previous, ...change };
	isSaving.value = true;
	try {
		values.value = await updatePromotionSettings(rootStore.publicApiContext, change);
		showToast({ type: 'success', title: successTitle, message: '' });
	} catch (error) {
		// The server can save the settings and still fail later, so show what it stored.
		values.value = await getPromotionSettings(rootStore.publicApiContext).catch(() => previous);
		showError(error, i18n.baseText('settings.promotions.reviews.error'));
	} finally {
		isSaving.value = false;
	}
}

function onToggle(value: boolean) {
	if (!value) {
		showDisableDialog.value = true;
		return;
	}
	void persist(
		{ reviewsEnabled: true },
		i18n.baseText('settings.promotions.reviews.success.enabled'),
	);
}

function confirmDisable() {
	showDisableDialog.value = false;
	void persist(
		{ reviewsEnabled: false },
		i18n.baseText('settings.promotions.reviews.success.disabled'),
	);
}

function onRequireApproval(selected: SelectValue | undefined) {
	if (selected !== 'whenConfigured' && selected !== 'alwaysRequired') return;
	if (selected === values.value?.requireApproval) return;
	void persist(
		{ requireApproval: selected },
		i18n.baseText('settings.promotions.reviews.requireApproval.success'),
	);
}
</script>

<template>
	<div>
		<N8nSettingsRowGroup>
			<N8nSettingsRow :show-divider="!(enabled && hasGenericGitPromote)">
				<template #info>
					<N8nText :bold="true">
						{{ i18n.baseText('settings.promotions.reviews.enable.title') }}
						<N8nPreviewBadge class="ml-4xs" data-test-id="promotion-reviews-preview-badge" />
					</N8nText>
					<N8nText size="small" color="text-light">
						{{ i18n.baseText('settings.promotions.reviews.enable.description') }}
					</N8nText>
				</template>
				<template #action>
					<N8nSwitch
						:model-value="enabled"
						size="large"
						:disabled="disabled"
						:aria-label="i18n.baseText('settings.promotions.reviews.enable.title')"
						data-test-id="promotion-reviews-toggle"
						data-attr="promotion-reviews-toggle"
						@update:model-value="onToggle"
					/>
				</template>
			</N8nSettingsRow>
			<div
				v-if="enabled && hasGenericGitPromote"
				:class="$style.notice"
				data-test-id="promotion-reviews-generic-git-notice"
			>
				<N8nIcon icon="triangle-alert" color="warning" size="small" />
				<N8nText size="small" color="text-light">
					{{ i18n.baseText('settings.promotions.reviews.genericGit.notSupported') }}
				</N8nText>
			</div>
			<N8nSettingsRow
				v-if="enabled"
				:title="i18n.baseText('settings.promotions.reviews.requireApproval.title')"
				data-test-id="promotion-reviews-require-approval-row"
			>
				<template #action>
					<N8nSelect2
						:model-value="values?.requireApproval"
						:items="requireApprovalOptions"
						size="medium"
						:disabled="disabled"
						:aria-label="i18n.baseText('settings.promotions.reviews.requireApproval.title')"
						data-test-id="promotion-reviews-require-approval-select"
						data-attr="promotion-reviews-require-approval-select"
						@update:model-value="onRequireApproval"
					/>
				</template>
			</N8nSettingsRow>
		</N8nSettingsRowGroup>

		<N8nAlertDialog
			:open="showDisableDialog"
			:title="i18n.baseText('settings.promotions.reviews.confirmDisable.headline')"
			:description="i18n.baseText('settings.promotions.reviews.confirmDisable.message')"
			@action="confirmDisable"
			@cancel="showDisableDialog = false"
			@update:open="showDisableDialog = $event"
		/>
	</div>
</template>

<style lang="scss" module>
// A second line of the toggle row: same side inset as the row, and the row divider below it.
.notice {
	display: flex;
	align-items: center;
	gap: var(--spacing--3xs);
	margin-inline: var(--spacing--sm);
	// Puts the note right under the description, one line height apart, like a second line.
	margin-top: calc(-1 * var(--spacing--xs));
	padding-bottom: var(--spacing--sm);
	border-bottom: var(--border-width, 1px) solid var(--border-color--subtle);
}
</style>
