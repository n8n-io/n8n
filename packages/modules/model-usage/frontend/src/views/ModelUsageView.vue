<script setup lang="ts">
import { useDocumentTitle } from '@n8n/composables/useDocumentTitle';
import { N8nSettingsLayout, N8nSettingsPageHeader } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { onMounted } from 'vue';

const i18n = useI18n();
const settingsStore = useSettingsStore();
const documentTitle = useDocumentTitle({ releaseChannel: settingsStore.settings.releaseChannel });

onMounted(() => {
	documentTitle.set(i18n.baseText('modelUsage.page.title'));
});
</script>

<template>
	<N8nSettingsLayout>
		<N8nSettingsPageHeader
			:title="i18n.baseText('modelUsage.page.title')"
			:description="i18n.baseText('modelUsage.page.description')"
		/>
	</N8nSettingsLayout>
</template>
