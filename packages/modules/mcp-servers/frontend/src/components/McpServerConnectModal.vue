<script setup lang="ts">
import type { McpServerResponse, McpServerUrlTarget } from '@n8n/api-types';
import {
	N8nDialog,
	N8nDialogBody,
	N8nDialogDescription,
	N8nDialogHeader,
	N8nDialogTitle,
	N8nText,
} from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { computed, ref } from 'vue';
import { I18nT } from 'vue-i18n';

import McpServerClientSetup from './McpServerClientSetup.vue';
import McpServerUrlTargetToggle from './McpServerUrlTargetToggle.vue';
import { liveSlug, useMcpServerUrl } from '../composables/useMcpServerUrl';
import { urlTargetFor } from '../utils/server-url-target';

const props = defineProps<{
	server: Pick<
		McpServerResponse,
		'id' | 'name' | 'slug' | 'project' | 'publishedSlug' | 'publishState'
	>;
	/** The test URL needs the update scope, so a person without it sees only the production URL. */
	canUseTestUrl: boolean;
}>();

const open = defineModel<boolean>('open', { required: true });

const i18n = useI18n();
const { urlFor } = useMcpServerUrl();

const pickedTarget = ref<McpServerUrlTarget | null>(null);
const target = computed<McpServerUrlTarget>({
	get: () => (props.canUseTestUrl ? urlTargetFor(props.server, pickedTarget.value) : 'published'),
	set: (next) => {
		pickedTarget.value = next;
	},
});

// The test URL gets its own client name and connector name, so one client can hold both URLs and
// the builder can tell them apart.
const TEST_CLIENT_NAME_SUFFIX = '-test';
const TEST_CONNECTOR_NAME_SUFFIX = ' (test)';

const setupServer = computed(() => {
	const isTest = target.value === 'preview';
	if (!isTest && !props.server.publishedSlug) return null;
	return {
		id: props.server.id,
		name: isTest ? `${props.server.name}${TEST_CONNECTOR_NAME_SUFFIX}` : props.server.name,
		slug: isTest ? `${props.server.slug}${TEST_CLIENT_NAME_SUFFIX}` : liveSlug(props.server),
		serverUrl: urlFor(props.server, target.value),
	};
});
</script>

<template>
	<N8nDialog
		v-model:open="open"
		:size="setupServer ? 'large' : 'small'"
		data-test-id="mcp-server-connect-modal"
	>
		<N8nDialogHeader>
			<div :class="$style.headerText">
				<N8nDialogTitle>
					{{ i18n.baseText('mcpServers.connect.title', { interpolate: { name: server.name } }) }}
				</N8nDialogTitle>
				<N8nDialogDescription>
					{{
						i18n.baseText(
							server.publishedSlug
								? 'mcpServers.connect.description'
								: 'mcpServers.share.unpublished',
						)
					}}
				</N8nDialogDescription>
			</div>
		</N8nDialogHeader>
		<N8nDialogBody v-if="setupServer" :class="$style.body">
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
			<McpServerUrlTargetToggle v-if="canUseTestUrl" v-model:target="target" :server="server" />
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
