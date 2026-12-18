<script setup lang="ts">
import type { McpServerResponse, McpServerUrlTarget } from '@n8n/api-types';
import { useI18n } from '@n8n/i18n';
import { computed } from 'vue';

import McpServerCopyField from './McpServerCopyField.vue';
import McpServerUrlTargetToggle from './McpServerUrlTargetToggle.vue';
import { useMcpServerUrl } from '../composables/useMcpServerUrl';

const props = defineProps<{
	server: Pick<McpServerResponse, 'slug' | 'publishedSlug' | 'publishState'>;
	/** The test URL needs the update scope, so a person without it sees only the production URL. */
	canUseTestUrl: boolean;
}>();

const target = defineModel<McpServerUrlTarget>('target', { required: true });

const i18n = useI18n();
const { urlFor } = useMcpServerUrl();

const url = computed(() => urlFor(props.server, props.canUseTestUrl ? target.value : 'published'));
</script>

<template>
	<div :class="$style.field" data-test-id="mcp-server-url-field">
		<McpServerUrlTargetToggle v-if="canUseTestUrl" v-model:target="target" :server="server" />
		<McpServerCopyField
			:value="url"
			:label="i18n.baseText('mcpServers.serverUrl.title')"
			data-test-id="mcp-server-url-value"
		/>
	</div>
</template>

<style lang="scss" module>
.field {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--xs);
}
</style>
