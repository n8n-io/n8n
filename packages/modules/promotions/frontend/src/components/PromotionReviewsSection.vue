<script setup lang="ts">
import type { PromotionSettings } from '@n8n/api-types';
import { useToast } from '@n8n/composables/useToast';
import { N8nSelect2, N8nSettingsRow, N8nSettingsRowGroup } from '@n8n/design-system';
import type { SelectOptionBase, SelectValue } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { useRootStore } from '@n8n/stores/useRootStore';
import { computed, onMounted, ref } from 'vue';

import { getPromotionSettings, updatePromotionSettings } from '../promotions.api';

const i18n = useI18n();
const { showToast, showError } = useToast();
const rootStore = useRootStore();

// Stays empty when loading fails, so the select never shows a guessed value as saved.
const values = ref<PromotionSettings>();
const isSaving = ref(false);
const disabled = computed(() => !values.value || isSaving.value);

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
	try {
		values.value = await getPromotionSettings(rootStore.publicApiContext);
	} catch (error) {
		showError(error, i18n.baseText('settings.promotions.reviews.error'));
	}
});

async function onRequireApproval(selected: SelectValue | undefined) {
	if (selected !== 'whenConfigured' && selected !== 'alwaysRequired') return;
	if (!values.value || selected === values.value.requireApproval) return;
	const previous = values.value;
	values.value = { ...previous, requireApproval: selected };
	isSaving.value = true;
	try {
		values.value = await updatePromotionSettings(rootStore.publicApiContext, {
			requireApproval: selected,
		});
		showToast({
			type: 'success',
			title: i18n.baseText('settings.promotions.reviews.requireApproval.success'),
			message: '',
		});
	} catch (error) {
		// The server can save the setting and still fail later, so show what it stored.
		values.value = await getPromotionSettings(rootStore.publicApiContext).catch(() => previous);
		showError(error, i18n.baseText('settings.promotions.reviews.error'));
	} finally {
		isSaving.value = false;
	}
}
</script>

<template>
	<N8nSettingsRowGroup>
		<N8nSettingsRow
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
</template>
