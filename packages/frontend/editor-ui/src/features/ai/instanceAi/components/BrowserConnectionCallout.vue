<script setup lang="ts">
import { computed, onMounted } from 'vue';
import { N8nCallout, N8nLink, N8nText } from '@n8n/design-system';
import type { CalloutTheme } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';

import { useConnectBrowserFromNode } from '@/features/ai/instanceAi/composables/useConnectBrowserFromNode';

const i18n = useI18n();
const { isConnected, isStatusLoaded, isConnecting, watchStatus, connectBrowser } =
	useConnectBrowserFromNode();

onMounted(() => {
	void watchStatus();
});

const theme = computed<CalloutTheme>(() => {
	if (!isStatusLoaded.value) return 'secondary';
	return isConnected.value ? 'success' : 'warning';
});

const message = computed(() => {
	if (!isStatusLoaded.value) return i18n.baseText('browserScript.connection.checking');
	if (isConnecting.value) return i18n.baseText('browserScript.connection.connecting');
	return isConnected.value
		? i18n.baseText('browserScript.connection.connected')
		: i18n.baseText('browserScript.connection.notConnected');
});

// Hidden while a connect is running, so a second click can't start another one.
const showConnect = computed(
	() => isStatusLoaded.value && !isConnected.value && !isConnecting.value,
);
</script>

<template>
	<N8nCallout :theme="theme" data-test-id="browser-connection-callout">
		<N8nText size="small">{{ message }}</N8nText>
		<template v-if="showConnect">
			{{ ' ' }}
			<N8nLink
				theme="secondary"
				size="small"
				:bold="true"
				:underline="true"
				data-test-id="browser-connection-connect"
				data-attr="browser-connection-connect"
				@click="connectBrowser"
			>
				{{ i18n.baseText('browserScript.connection.connect') }}
			</N8nLink>
		</template>
	</N8nCallout>
</template>
