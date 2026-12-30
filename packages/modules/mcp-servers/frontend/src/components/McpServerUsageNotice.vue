<script setup lang="ts">
import { N8nCallout, N8nLink } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { computed } from 'vue';
import { I18nT } from 'vue-i18n';
import { useRouter } from 'vue-router';

import { MCP_SERVER_VIEW } from '../mcp-servers.constants';

/** The list shows this many server names, then "and N more". */
const MAX_NAMES = 5;

type UsingServer = { id: string; name: string; projectId: string };

const props = defineProps<{
	kind: 'workflow' | 'agent' | 'skill';
	/** The servers that use the resource, in projects where the person can read servers. */
	servers: UsingServer[];
	/** The servers that use the resource in projects where the person cannot read servers. */
	hiddenCount: number;
}>();

const i18n = useI18n();
const router = useRouter();

const total = computed(() => props.servers.length + props.hiddenCount);
/** One server and nothing hidden: the sentence names it, with no list. */
const onlyServer = computed(() =>
	props.hiddenCount === 0 && props.servers.length === 1 ? props.servers[0] : null,
);
const shown = computed(() => props.servers.slice(0, MAX_NAMES));
const more = computed(() => props.servers.length - shown.value.length);

const hrefOf = (server: UsingServer) =>
	router.resolve({
		name: MCP_SERVER_VIEW,
		params: { projectId: server.projectId, serverId: server.id },
	}).href;
</script>

<template>
	<N8nCallout theme="warning" icon="triangle-alert" data-test-id="mcp-server-usage-notice">
		<I18nT
			v-if="onlyServer"
			:keypath="`mcpServers.usage.${props.kind}.one`"
			tag="span"
			scope="global"
		>
			<template #name>
				<N8nLink :to="hrefOf(onlyServer)" new-window data-test-id="mcp-server-usage-server">
					{{ onlyServer.name }}
				</N8nLink>
			</template>
		</I18nT>
		<template v-else>
			{{
				i18n.baseText(`mcpServers.usage.${props.kind}.many`, {
					adjustToNumber: total,
					interpolate: { count: String(total) },
				})
			}}
			<ul :class="$style.servers">
				<li v-for="server in shown" :key="server.id" data-test-id="mcp-server-usage-server">
					<N8nLink :to="hrefOf(server)" new-window>{{ server.name }}</N8nLink>
				</li>
				<li v-if="more > 0" data-test-id="mcp-server-usage-more">
					{{ i18n.baseText('mcpServers.usage.more', { interpolate: { count: String(more) } }) }}
				</li>
				<li v-if="props.hiddenCount > 0" data-test-id="mcp-server-usage-hidden">
					{{
						i18n.baseText('workflows.dependencies.hiddenNotice', {
							adjustToNumber: props.hiddenCount,
							interpolate: { count: String(props.hiddenCount) },
						})
					}}
				</li>
			</ul>
		</template>
	</N8nCallout>
</template>

<style module lang="scss">
.servers {
	margin: var(--spacing--3xs) 0 0;
	padding-inline-start: var(--spacing--md);
	list-style: disc;
}
</style>
