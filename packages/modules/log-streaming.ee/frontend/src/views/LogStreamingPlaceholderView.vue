<script lang="ts" setup>
import { onMounted } from 'vue';
import { useI18n } from '@n8n/i18n';
import { N8nText } from '@n8n/design-system';
import { useDocumentTitle } from '@n8n/composables/useDocumentTitle';
import { useSettingsStore } from '@n8n/stores/settings.store';
import LogStreamingPaywall from '../components/LogStreamingPaywall.vue';

const i18n = useI18n();
const documentTitle = useDocumentTitle({
	releaseChannel: useSettingsStore().settings.releaseChannel,
});

onMounted(() => {
	documentTitle.set(i18n.baseText('settings.log-streaming.heading'));
});
</script>

<template>
	<div>
		<div class="mb-2xl">
			<N8nText step="2xl">
				{{ i18n.baseText('settings.log-streaming.heading') }}
			</N8nText>
		</div>
		<LogStreamingPaywall />
	</div>
</template>
