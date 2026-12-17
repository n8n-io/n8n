<script setup lang="ts">
import { useToast } from '@n8n/composables/useToast';
import { N8nSettingsEnableRow } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { ResponseError } from '@n8n/rest-api-client';
import { useRootStore } from '@n8n/stores/useRootStore';
import { onMounted, ref } from 'vue';

import { getPromotionSettings, updatePromotionSettings } from '../promotions.api';

const i18n = useI18n();
const toast = useToast();
const rootStore = useRootStore();

const enabled = defineModel<boolean>('enabled', { default: false });
// Stays true when loading fails, so the switch never offers a guessed value as saved.
const busy = ref(true);

onMounted(async () => {
	try {
		enabled.value = (await getPromotionSettings(rootStore.publicApiContext)).projectEnvironments;
		busy.value = false;
	} catch (error) {
		toast.showError(
			error,
			i18n.baseText('settings.promotions.projectEnvironments.toast.error.load'),
			{ message: i18n.baseText('settings.promotions.projectEnvironments.toast.error.description') },
		);
	}
});

async function save(value: boolean) {
	busy.value = true;
	try {
		enabled.value = (
			await updatePromotionSettings(rootStore.publicApiContext, { projectEnvironments: value })
		).projectEnvironments;
		// No success toast: the switch shows the new state, and the entry row appears below it.
	} catch (error) {
		// The server can save the setting and the response can still fail, so show what it stored.
		enabled.value = await getPromotionSettings(rootStore.publicApiContext)
			.then((settings) => settings.projectEnvironments)
			.catch(() => enabled.value);
		if (error instanceof ResponseError && error.httpStatusCode === 409) {
			toast.showMessage({
				title: i18n.baseText('settings.promotions.projectEnvironments.toast.error.disable'),
				message: i18n.baseText(
					'settings.promotions.projectEnvironments.toast.error.disable.description',
				),
				type: 'error',
				duration: 0,
			});
			return;
		}
		toast.showError(
			error,
			i18n.baseText(
				value
					? 'settings.promotions.projectEnvironments.toast.error.enable'
					: 'settings.promotions.projectEnvironments.toast.error.disable',
			),
			{ message: i18n.baseText('settings.promotions.projectEnvironments.toast.error.description') },
		);
	} finally {
		busy.value = false;
	}
}
</script>

<template>
	<N8nSettingsEnableRow
		:title="i18n.baseText('settings.promotions.projectEnvironments.enable.title')"
		:description="i18n.baseText('settings.promotions.projectEnvironments.description')"
		:enabled="enabled"
		:disabled="busy"
		switch-test-id="promotion-project-environments-switch"
		@update:enabled="save"
	/>
</template>
