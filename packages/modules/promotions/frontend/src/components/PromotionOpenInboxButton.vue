<script setup lang="ts">
import { N8nButton } from '@n8n/design-system';
import { INBOX_VIEW } from '@n8n/frontend-constants/inbox';
import { useI18n } from '@n8n/i18n';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useRouter } from 'vue-router';

const i18n = useI18n();
const router = useRouter();
const settingsStore = useSettingsStore();

async function openInbox() {
	await router.push({ name: INBOX_VIEW });
}
</script>

<template>
	<N8nButton
		v-if="settingsStore.settings.inbox?.enabled"
		variant="outline"
		size="small"
		data-test-id="promotion-open-inbox"
		@click="openInbox"
	>
		{{ i18n.baseText('promotions.reviewBlocker.link') }}
	</N8nButton>
</template>
