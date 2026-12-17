<script setup lang="ts">
import type { McpServerResponse } from '@n8n/api-types';
import {
	N8nDialog,
	N8nDialogBody,
	N8nDialogDescription,
	N8nDialogHeader,
	N8nDialogTitle,
	N8nText,
} from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { computed } from 'vue';
import { I18nT } from 'vue-i18n';

import McpServerClientSetup from './McpServerClientSetup.vue';
import { liveSlug, useMcpServerUrl } from '../composables/useMcpServerUrl';

const props = defineProps<{
	server: Pick<McpServerResponse, 'id' | 'name' | 'slug' | 'publishedSlug' | 'project'>;
}>();

const open = defineModel<boolean>('open', { required: true });

const i18n = useI18n();
const { serverUrl } = useMcpServerUrl();

const setupServer = computed(() => ({
	id: props.server.id,
	name: props.server.name,
	slug: liveSlug(props.server),
	serverUrl: props.server.publishedSlug
		? serverUrl(props.server.publishedSlug)
		: `${serverUrl(props.server.slug)}/preview`,
}));
</script>

<template>
	<N8nDialog v-model:open="open" size="large" data-test-id="mcp-server-connect-modal">
		<N8nDialogHeader>
			<div :class="$style.headerText">
				<N8nDialogTitle>
					{{ i18n.baseText('mcpServers.connect.title', { interpolate: { name: server.name } }) }}
				</N8nDialogTitle>
				<N8nDialogDescription>
					{{ i18n.baseText('mcpServers.connect.description') }}
				</N8nDialogDescription>
			</div>
		</N8nDialogHeader>
		<N8nDialogBody :class="$style.body">
			<N8nText size="small" color="text-light" tag="p" data-test-id="mcp-server-connect-who">
				<I18nT
					v-if="server.project.type === 'team'"
					keypath="mcpServers.share.who.team"
					scope="global"
				>
					<template #project>
						<strong :class="$style.emphasis">{{ server.project.name }}</strong>
					</template>
				</I18nT>
				<template v-else>
					{{ i18n.baseText('mcpServers.share.who.personalUnnamed') }}
				</template>
			</N8nText>
			<McpServerClientSetup :class="$style.setup" :server="setupServer" surface="connect_modal" />
		</N8nDialogBody>
	</N8nDialog>
</template>

<style lang="scss" module>
.setup {
	--n8n-item-group--shadow: none;
}

.headerText {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--2xs);
	min-width: 0;
}

.body {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--xs);
}

.emphasis {
	font-weight: var(--font-weight--bold);
}
</style>
